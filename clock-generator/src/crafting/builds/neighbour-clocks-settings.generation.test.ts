// What the user chose stays in the clocks that the step next to Coordinated Sources makes (alternatives/neighbour-clocks-task.ts):
// each case is a build where the step makes clocks beside the setting, whether or not one of them is selected.
import { createRequire } from "node:module";
import { afterEach, expect, it, vi } from "vitest";
import type { Config } from "../../config";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { generateClockAlternatives } from "../alternatives/alternatives";
import type { ClockAlternative } from "../alternatives/alternatives-types";
import { quiet } from "../generate-blueprint-test-helpers";
import { withMakerLog, type MakerLogEvent } from "../run-log/maker-log";

// The built engine calls the step through the CommonJS exports that Node caches.
const requireBuilt = createRequire(__filename);
const step = requireBuilt("../../../dist/crafting/alternatives/neighbour-clocks-task.js") as typeof import("../alternatives/neighbour-clocks-task");

afterEach(() => { vi.restoreAllMocks(); });

/** The clocks the step makes on a sample with a setting, and what its runs simulated */
async function madeWith(sample: keyof typeof config_paths, set: (config: Config) => void) {
    const config = await loadConfigFromFile(config_paths[sample]);
    set(config);
    const steps = vi.spyOn(step, "neighbourClocksOnBuild");
    let ticks: { maker: string; purpose: string; stage: string }[] = [];
    withMakerLog((event: MakerLogEvent) => { if (event.event === "ticks") ticks = event.rows as typeof ticks; }, () => generateClockAlternatives(config, { logger: quiet }));
    expect(steps).toHaveBeenCalledTimes(1);
    const made: ClockAlternative[] = steps.mock.results[0].value.flatMap((run: { alternatives: ClockAlternative[] }) => run.alternatives);
    expect(made.length).toBeGreaterThan(0);
    return { made, ticks: ticks.filter(it => it.maker === "neighbour-clocks") };
}

type Overrides = NonNullable<Config["overrides"]>;
type EnableControl = NonNullable<NonNullable<Config["inserters"][number]["overrides"]>["enable_control"]>;
const onInserter = (id: number, enable_control: unknown) => (config: Config) => {
    config.inserters.find(it => it.id === id)!.overrides = { enable_control: enable_control as EnableControl };
};
const onDrill = (overrides: object) => (config: Config) => { config.drills!.configs[0].overrides = overrides; };
const overall = (overrides: Overrides) => (config: Config) => { config.overrides = overrides; };

const own_windows = [{ start: 207, end: 217 }];
const drill_windows = [{ start: 0, end: 59 }];

it("keeps the user's own windows of an inserter", async () => {
    const { made } = await madeWith("ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END", onInserter(1, { mode: "CLOCKED", ranges: own_windows }));
    for (const { result } of made) expect(result.clock_windows["inserter:1"]).toEqual(own_windows);
}, 120_000);

it("gives no windows to an inserter that the user keeps enabled", async () => {
    const { made } = await madeWith("ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END", onInserter(3, { mode: "ALWAYS" }));
    for (const { result } of made) {
        expect(Object.keys(result.clock_windows).sort()).toEqual(["inserter:1", "inserter:4"]);
        expect(result.always_on_reasons).toMatchObject({ "inserter:3": { kind: "override" } });
    }
}, 120_000);

it.each([
    ["the user's own windows of a drill", { enable_control: { mode: "CLOCKED", ranges: drill_windows } }, drill_windows],
    ["a drill that the user keeps enabled", { enable_control: { mode: "ALWAYS" } }, undefined],
    ["the extra ticks of a drill's windows", { extra_window_ticks: 5 }, [{ start: 10, end: 15 }]],
])("keeps %s", async (_, overrides, windows) => {
    const { made } = await madeWith("IRON_PLATE_80_CAR_CHEST", onDrill(overrides));
    for (const { result } of made) expect(result.clock_windows["drill:1"]).toEqual(windows);
}, 120_000);

it("keeps the forced number of output swings", async () => {
    // the generator picks three
    const { made } = await madeWith("LDS_240", overall({ terminal_swing_count: 6 }));
    for (const { result } of made) expect(result.used_terminal_swing_count).toBe(6);
}, 120_000);

it("judges from the start the user names, and from more starts where the user asks for them", async () => {
    // only a run from the backpressure start fills the build first
    const fills = ({ ticks }: Awaited<ReturnType<typeof madeWith>>) => ticks.some(it => it.stage === "prepare");
    const cold = await madeWith("IRON_ORE_VOIDER_400_OVERBEACONED", overall({ judged_start: "cold", check_start_dependence: true }));
    expect(fills(cold)).toBe(false);
    for (const { assessment } of cold.made) expect(assessment.start_dependence).toMatchObject({ verdict: "stable" });
    vi.restoreAllMocks();
    const by_default = await madeWith("IRON_ORE_VOIDER_400_OVERBEACONED", overall({}));
    expect(fills(by_default)).toBe(true);
    for (const { assessment } of by_default.made) expect(assessment.start_dependence).toBeNull();
}, 120_000);

it("makes the loss trials on one copy only where the user switches those with the copies off", async () => {
    const withCopies = ({ ticks }: Awaited<ReturnType<typeof madeWith>>) => ticks.some(it => it.purpose === "trial_copies");
    expect(withCopies(await madeWith("MILITARY_SCIENCE_240", overall({ disturbance_trials_on_copies: false })))).toBe(false);
    vi.restoreAllMocks();
    expect(withCopies(await madeWith("MILITARY_SCIENCE_240", overall({})))).toBe(true);
}, 240_000);
