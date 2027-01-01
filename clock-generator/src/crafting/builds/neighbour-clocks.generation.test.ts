import { createRequire } from "node:module";
import { afterEach, expect, it, vi } from "vitest";
import type { Config } from "../../config";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { quiet } from "../generate-blueprint-test-helpers";
import { withMakerLog, type MakerLogEvent } from "../run-log/maker-log";
import { leaveOutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

// The built engine calls these modules through the CommonJS exports that Node caches.
const requireBuilt = createRequire(__filename);
const tasks = requireBuilt("../../../dist/crafting/alternatives/alternatives-tasks.js") as typeof import("../alternatives/alternatives-tasks");
const run_one = requireBuilt("../../../dist/crafting/alternatives/alternatives-run-one.js") as typeof import("../alternatives/alternatives-run-one");
const { EntityRouteError } = requireBuilt("../../../dist/crafting/clock/enable-control-router.js") as typeof import("../clock/enable-control-router");

afterEach(() => { vi.restoreAllMocks(); });

// The count of the clock whose settings the search of Coordinated Sources ended on, or of the other strategy that was selected, after
// its enable windows were shortened. A neighbour of those settings has fewer wakeups once its windows are shortened too.
it.each([
    ["MILITARY_SCIENCE_240", 360, 270, undefined],
    ["LOGISTIC_SCIENCE_240_DIRECT_INSERT", 37.5, 12.5, undefined],
    // another strategy has the selected clock without the step; the end is that clock under the name of Coordinated Sources, so it is not tried
    ["IRON_ORE_VOIDER_400_OVERBEACONED", 766.6, 233.33, ["chest:2", "chest:1"]],
] as const)("selects a clock with fewer wakeups than the end of the search has on %s", async (name, without_the_step, with_the_step, sources) => {
    const { selected, tried } = await stepOn(name);
    if (sources !== undefined) expect(tried.map(it => it.source)).toEqual(sources);
    expect(selected.verdict).toBe("stable");
    expect(selected.assessment.wake_ups_per_minute).toBeLessThan(without_the_step);
    expect(selected.assessment.wake_ups_per_minute).toBeCloseTo(with_the_step);
    expect(selected).toMatchObject({ id: "coordinated_sources", maker: "per-branch", strategy: { id: null, routing: { router: "coordinated_sources" } } });
    expect(selected.result.coordinated_sources).toBeDefined();
    // the words and the numbers are of the clock as it is now, not of the strategy or the windows before
    expect(selected.label).toMatch(/^Coordinated Sources/);
    expect(selected.description).toContain("gave one source another setting");
    const from_starts = selected.assessment.wake_ups_from_starts;
    expect(selected.description.includes("on average")).toBe(from_starts !== undefined);
    if (from_starts !== undefined) expect(selected.description).toContain(`${Math.round(from_starts.mean)} on average`);
}, 240_000);

/** What the log of a generation says of the step, and the clocks that were handed to a shortening */
async function stepOn(sample: keyof typeof config_paths, set: (config: Config) => void = () => {}) {
    const config = await loadConfigFromFile(config_paths[sample]);
    set(config);
    const preShortenings = vi.spyOn(tasks, "preTightenSelectedOnBuild");
    const shortenings = vi.spyOn(tasks, "tightenSelectedOnBuild");
    const events: MakerLogEvent[] = [];
    const { alternatives, selected_index } = withMakerLog(event => { events.push(event); }, () => generateClockAlternatives(config, { logger: quiet }));
    const ticks = events.find(it => it.event === "ticks")!.rows as { maker: string }[];
    return { selected: alternatives[selected_index], pre_shortenings: preShortenings.mock.calls.length,
        shortenings: shortenings.mock.calls.length,
        steps: shortenings.mock.calls.flatMap(([, { fewer_wake_ups_than }], i) => fewer_wake_ups_than === undefined ? []
            : [{ fewer_wake_ups_than, shortened: shortenings.mock.results[i].value !== null }]),
        tried: events.filter(it => it.event === "neighbour").map(({ source, outcome, reason }) => ({ source, outcome, reason })),
        ran: ticks.some(it => it.maker === "neighbour-clocks") };
}

it("does not shorten a clock that the search would not take, beside one that it takes", async () => {
    const { tried, pre_shortenings, shortenings, selected } = await stepOn("LOGISTIC_SCIENCE_240");
    expect(tried).toEqual([
        { source: "belt:2", outcome: "made", reason: null },
        { source: "machine:1", outcome: "dropped", reason: { code: "does_not_hold_with_copies", check: "shared_lanes" } },
    ]);
    // the selected clock is pre-screened once (no shorter clock found), and only the one neighbour candidate made is tightened
    expect(pre_shortenings).toBe(1);
    expect(shortenings).toBe(1);
    expect(selected.id).toBe("takt_batches_observed");
}, 120_000);

it("logs a clock whose windows no strategy can name as dropped, and leaves the selected clock as it was", async () => {
    const make = run_one.runAlternativeOfWithModel;
    vi.spyOn(run_one, "runAlternativeOfWithModel").mockImplementation((...args) => {
        if (args[1].description.includes("gave one source another setting")) throw new EntityRouteError("no strategy");
        return make(...args);
    });
    const { tried, selected } = await stepOn("LOGISTIC_SCIENCE_240");
    expect(tried).toEqual([
        { source: "belt:2", outcome: "dropped", reason: { code: "other" } },
        { source: "machine:1", outcome: "dropped", reason: { code: "does_not_hold_with_copies", check: "shared_lanes" } },
    ]);
    expect(selected.id).toBe("takt_batches_observed");
}, 120_000);

// where it is that clock, only the neighbours are tried: the ore voider above
it("tries the end of the search itself where it is another clock than the shortened one", async () => {
    const { tried, steps } = await stepOn("ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END");
    expect(tried.map(it => it.source)).toEqual(["chest:2", "belt:1", null]);
    // none of the three can get below the 60 wakeups of the selected clock, so no shortened clock of them is confirmed
    expect(steps).toEqual(Array(3).fill({ fewer_wake_ups_than: 60_000, shortened: false }));
}, 120_000);

it("simulates nothing where the selected clock has no wakeups, and where no source has another setting", async () => {
    expect(await stepOn("COPPER_CABLE_FAST")).toMatchObject({ ran: false, tried: [] });
    // with one of the two inserters of the car always enabled, no clock gives a source other windows
    expect(await stepOn("IRON_ORE_VOIDER_400_OVERBEACONED", config => { config.inserters[0].overrides = { enable_control: { mode: "ALWAYS" } }; }))
        .toMatchObject({ ran: false, tried: [], selected: { assessment: { wake_ups_per_minute: expect.closeTo(1633.33) } } });
}, 120_000);
