import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";
import { blockedOutputClockCases, blockedOutputClockConfig } from "../../tests/game/builds/blocked-output-clock-fixtures";
import { ConfigPaths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { generateClockAlternatives, runTightenSelectedTask, tightenSelectedInputOf } from "./alternatives";
import { quiet } from "./generate-blueprint-test-helpers";
import { tightenSelectedTaskOf } from "./tighten-selected-task";
import { MAX_TIGHTEN_CONFIRMS, MAX_TIGHTEN_SCREENS } from "./tighten-verified-clock";
import type { AsBuiltRun } from "./trial";

// The built engine calls these modules through the CommonJS exports that Node caches.
const requireBuilt = createRequire(__filename);
const routing = requireBuilt("../../dist/crafting/enable-control-router.js") as typeof import("./enable-control-router");
const selectedTasks = requireBuilt("../../dist/crafting/tighten-selected-task.js") as typeof import("./tighten-selected-task");
const trials = requireBuilt("../../dist/crafting/trial.js") as typeof import("./trial");

const options = { logger: quiet };
const blocked = blockedOutputClockCases().find(it => it.name === "blocked-output-turbo-stack-3")!;
const cases = [
    ["accumulator", () => loadConfigFromFile(ConfigPaths.ACCUMULATOR_320)],
    ["Coordinated Sources", () => loadConfigFromFile(ConfigPaths.ADVANCED_CIRCUIT_240)],
    ["Region Layer", () => loadConfigFromFile(ConfigPaths.PROCESSING_UNIT_80_CIRCUIT_EXPORT)],
    ["planned whole tick", () => loadConfigFromFile(ConfigPaths.ELECTRIC_FURNACE_20)],
    ["phase-shifted batch", async () => blockedOutputClockConfig(blocked)],
] as const;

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
    const screened = checks.mock.calls.filter(it => it[4] === trials.AS_BUILT_START_PHASES);
    const confirmed = checks.mock.calls.filter(it => it[4] === trials.FULL_CHECK_START_PHASES);
    checks.mockRestore();
    expect(screened.length).toBeLessThanOrEqual(MAX_TIGHTEN_SCREENS);
    expect(confirmed.length).toBeLessThanOrEqual(MAX_TIGHTEN_CONFIRMS);
    const worker = replacement?.alternatives[0] ?? selected;
    const after = generateClockAlternatives(config, options);
    expect(after.alternatives[after.selected_index]).toMatchObject({
        id: worker.id, assessment: { wake_ups_per_minute: worker.assessment.wake_ups_per_minute },
        result: { clock_windows: worker.result.clock_windows },
    });
    if (name === "accumulator") {
        expect(confirmed).toHaveLength(1);
        expect(confirmed[0][7]).toBeUndefined();
        expect(worker.assessment.wake_ups_per_minute!).toBeLessThan(selected.assessment.wake_ups_per_minute!);
        expect(worker.description).toBe(selected.description);

        const check = trials.runAsBuiltCheck;
        const reject = vi.spyOn(trials, "runAsBuiltCheck").mockImplementation((...args) => {
            const checked = Reflect.apply(check, undefined, args) as AsBuiltRun;
            return args[4] !== trials.FULL_CHECK_START_PHASES || checked === null ? checked
                : { ...checked, check: { ...checked.check, holds: false } };
        });
        try {
            expect(runTightenSelectedTask(config, task.input, options)).toBeNull();
            expect(reject.mock.calls.filter(args => args[4] === trials.FULL_CHECK_START_PHASES)).toHaveLength(1);
        } finally {
            reject.mockRestore();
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
    {file: ConfigPaths.INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK, expected: 0, orbit: "1"},
    {file: ConfigPaths.AUTOMATION_SCIENCE_240, expected: 70, orbit: "0"},
    {file: ConfigPaths.AUTOMATION_SCIENCE_240, expected: 350 / 3, orbit: "1"},
])("holds the belt closing-edge gate on $file with Orbit Judging set to $orbit", async ({file, expected, orbit}) => {
    const config = await loadConfigFromFile(file);
    vi.stubEnv("CLOCK_ORBIT_JUDGING", orbit);
    try {
        const generated = generateClockAlternatives(config, options);
        const selected = generated.alternatives[generated.selected_index];
        expect(selected.verdict).toBe("stable");
        expect(selected.assessment.wake_ups_per_minute).toBe(expected);
        expect(selected.assessment.disturbance_trial?.survives).toBe(true);
    } finally {
        vi.unstubAllEnvs();
    }
}, 120_000);
