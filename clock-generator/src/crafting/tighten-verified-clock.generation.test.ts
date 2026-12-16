import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";
import { blockedOutputClockCases, blockedOutputClockConfig } from "../../tests/game/builds/blocked-output-clock-fixtures";
import { ConfigPaths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { generateClockAlternatives, runTightenSelectedTask, tightenSelectedInputOf, type ClockAlternative } from "./alternatives";
import { quiet, withSearches } from "./generate-blueprint-test-helpers";
import { tightenSelectedTaskOf } from "./tighten-selected-task";
import { deciderGroupsOf, MAX_TIGHTEN_CONFIRMS, MAX_TIGHTEN_PASSES } from "./tighten-verified-clock";
import type { AsBuiltRun } from "./trial";

// The built engine calls these modules through the CommonJS exports that Node caches.
const requireBuilt = createRequire(__filename);
const routing = requireBuilt("../../dist/crafting/enable-control-router.js") as typeof import("./enable-control-router");
const selectedTasks = requireBuilt("../../dist/crafting/tighten-selected-task.js") as typeof import("./tighten-selected-task");
const trials = requireBuilt("../../dist/crafting/trial.js") as typeof import("./trial");
const pricing = requireBuilt("../../dist/crafting/priced-proof.js") as typeof import("./priced-proof");

const options = { logger: quiet };
const blocked = blockedOutputClockCases().find(it => it.name === "blocked-output-turbo-stack-3")!;
const cases = [
    ["accumulator", () => loadConfigFromFile(ConfigPaths.ACCUMULATOR_320)],
    ["Coordinated Sources", () => loadConfigFromFile(ConfigPaths.ADVANCED_CIRCUIT_240)],
    ["Region Layer", async () => withSearches(await loadConfigFromFile(ConfigPaths.UTILITY_SCIENCE_320_METERED_TAKERS))],
    ["planned whole tick", () => loadConfigFromFile(ConfigPaths.ELECTRIC_FURNACE_20)],
    ["late opening", () => loadConfigFromFile(ConfigPaths.PROCESSING_UNIT_80_CIRCUIT_EXPORT)],
    ["phase-shifted batch", async () => blockedOutputClockConfig(blocked)],
] as const;

it("prices the final selected clock once after tightening its windows", async () => {
    const config = await loadConfigFromFile(ConfigPaths.ACCUMULATOR_320);
    const suppress = vi.spyOn(selectedTasks, "tightenSelectedTaskOf").mockReturnValueOnce(null);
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
    const config = await configOf();
    const suppress = vi.spyOn(selectedTasks, "tightenSelectedTaskOf").mockReturnValueOnce(null);
    const before = generateClockAlternatives(config, options);
    suppress.mockRestore();
    const selected = before.alternatives[before.selected_index];
    if (name === "Region Layer") expect(selected.maker).toBe("region-layer");
    const task = tightenSelectedTaskOf({ tightenInput: tightenSelectedInputOf(selected) })!;
    const checks = vi.spyOn(trials, "runAsBuiltCheck");
    const replacement = runTightenSelectedTask(config, JSON.parse(JSON.stringify(task.input)), options);
    const confirmed = checks.mock.calls.filter(it => it[4] === trials.FULL_CHECK_START_PHASES);
    const captures = checks.mock.calls.filter(it => it.at(-1) === "long-run");
    checks.mockRestore();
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
}, 300_000);

it.each([
    [ConfigPaths.INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK, 0],
    [ConfigPaths.AUTOMATION_SCIENCE_240, 70],
    [ConfigPaths.ELECTRIC_FURNACE_20, 25 / 6],
    // late openings would win the first pass and leave the second short of this; the passes without them reach it
    [ConfigPaths.ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED, 1407.375],
])("preserves verified wake-up counts on %s", async (file, expected) => {
    const config = await loadConfigFromFile(file);
    const generated = generateClockAlternatives(config, options);
    const selected = generated.alternatives[generated.selected_index];
    expect(selected.verdict).toBe("stable");
    expect(selected.assessment.wake_ups_per_minute).toBe(expected);
    expect(selected.assessment.disturbance_trial?.survives).toBe(true);
}, 120_000);

it.each([
    [ConfigPaths.ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END, 63.75],
    [ConfigPaths.UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN, 1950 / 7],
])("does not exceed the verified wake-up count on %s", async (file, ceiling) => {
    const config = await loadConfigFromFile(file);
    const generated = generateClockAlternatives(config, options);
    const selected = generated.alternatives[generated.selected_index];
    expect(selected.verdict).toBe("stable");
    expect(selected.assessment.wake_ups_per_minute).toBeLessThanOrEqual(ceiling);
}, 120_000);

it("preserves copies recovery when tightening Military Science", async () => {
    const config = await loadConfigFromFile(ConfigPaths.MILITARY_SCIENCE_240);
    const generated = generateClockAlternatives(config, options);
    const selected = generated.alternatives[generated.selected_index];
    expect(selected.assessment.disturbance_trial?.on_copies).toMatchObject({ survives: true });
    expect(selected.assessment.disturbance_trial?.on_copies?.recovered_after_window_cycles).toBeLessThanOrEqual(9);
}, 120_000);

it("keeps the selected clock's decider grouping on productivity module 80", async () => {
    // narrowing one of two inserters that share a decider would split it: one more decider and more signals
    const config = await loadConfigFromFile(ConfigPaths.PRODUCTIVITY_MODULE_80_CHEST_CHAIN);
    const generated = generateClockAlternatives(config, options);
    const selected = generated.alternatives[generated.selected_index];
    expect(selected.assessment.wake_ups_per_minute).toBe(308.75);
    expect(selected.deciders).toBe(11);
    expect(selected.assessment.signals_per_minute).toBe(700);
}, 300_000);

it.each([
    // below the strict safe ceiling of the M6 search
    ["late opening", ConfigPaths.PROCESSING_UNIT_80_CIRCUIT_EXPORT, (wake_ups: number) => expect(wake_ups).toBeLessThan(1972.5), 7, 1650],
    ["per-window opening delay", ConfigPaths.ROCKET_FUEL_60,
        (wake_ups: number) => expect(wake_ups).toBeLessThanOrEqual(509.063), 4, 402.1875],
] as const)("narrows windows by a %s and keeps the deciders and signals on %s", async (_kind, file, expectWakeUps, planned, signals) => {
    const config = await loadConfigFromFile(file);
    const suppress = vi.spyOn(selectedTasks, "tightenSelectedTaskOf").mockReturnValueOnce(null);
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
    const wakeUps = selected.assessment.wake_ups_per_minute;
    expect(wakeUps).not.toBeNull();
    expectWakeUps(wakeUps!);
    expect(plannedOf(selected)).toHaveLength(planned);
    expect(plannedOf(untightened)).toHaveLength(planned);
    expect(selected.deciders).toBe(untightened.deciders);
    expect(selected.assessment.signals_per_minute).toBe(signals);
    expect(untightened.assessment.signals_per_minute).toBe(signals);
}, 300_000);
