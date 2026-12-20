// A clock with no enable windows, made by a stub of the clock maker: the primary clock of a build with windows, with its
// controls taken out and its planning run's count left as it is, so that it is listed. Its ranking says that it has no
// enable windows, and no clock with windows is marked so.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../config/schema";
import { test_config_paths } from "../../tests/configs/paths";
import { loadConfigFromFile } from "../config/loader";
import { generateClockAlternatives } from "./alternatives";
import { planClockAlternatives } from "./alternatives-plan";
import { switchesNothing } from "./enable-control-router";
import type { BlueprintGenerationResult, GenerateClockOptions } from "./plan/unclocked-run-types";

const stub = vi.hoisted(() => ({
    /** The results of the clock maker's calls, in order, after the stub's change */
    calls: [] as BlueprintGenerationResult[],
    /** Take the first call's controls out */
    empty: false,
}));

vi.mock("./generate-clock", async importOriginal => {
    const actual = await importOriginal<typeof import("./generate-clock")>();
    const original = actual.generateClockWithSwingBackoff as (config: Config, options: GenerateClockOptions, ...rest: unknown[]) => BlueprintGenerationResult;
    return {
        ...actual,
        generateClockWithSwingBackoff: (config: Config, options: GenerateClockOptions, ...rest: unknown[]) => {
            const made = original(config, options, ...rest);
            const result = stub.empty && stub.calls.length === 0 ? emptied(made) : made;
            stub.calls.push(result);
            return result;
        },
    };
});

beforeEach(() => {
    stub.calls.length = 0;
    stub.empty = false;
});

const quiet = { log() { }, warn() { }, error() { }, debug() { } };

/** The clock's controls taken out: no windows, no inserter clock outside the plan, and each entity that had one always on */
function emptied(result: BlueprintGenerationResult): BlueprintGenerationResult {
    const ids = [...Object.keys(result.clock_windows), ...Object.keys(result.unplanned_inserter_clocks ?? {})];
    return { ...result, clock_windows: {}, unplanned_inserter_clocks: {},
        always_on_reasons: { ...Object.fromEntries(ids.map(id => [id, { kind: "no-swing" as const }])), ...result.always_on_reasons } };
}

/** The primary clock's maker */
const PRIMARY = "planned-belt-slack";

const military = async () => {
    const sample = await loadConfigFromFile(test_config_paths.MILITARY_SCIENCE_120_COAL_LANE_PER_COPY);
    return { ...sample, overrides: { ...sample.overrides, judged_start: "cold" as const } };
};

/** The setup: the stub's call was the first, its clock switches nothing and its planning run moved items */
function expectPrimaryEmptied() {
    expect(stub.calls.length).toBeGreaterThan(0);
    const primary = stub.calls[0];
    expect(switchesNothing(primary)).toBe(true);
    expect(primary.stability_check.actual_output_items).toBeGreaterThan(0);
}

describe("the ranking of a clock with no enable windows", () => {
    it("says so for the primary clock with its controls taken out, in the plan", async () => {
        stub.empty = true;
        const plan = planClockAlternatives(await military(), { logger: quiet });
        expectPrimaryEmptied();
        expect(plan.primary).not.toBeNull();
        const listed = plan.primary!.alternatives.filter(it => it.maker === PRIMARY);
        expect(listed.length).toBeGreaterThan(0);
        expect(listed.every(it => switchesNothing(it.result))).toBe(true);
        expect(listed.map(it => it.ranking.no_enable_windows)).toEqual(listed.map(() => true));
    }, 300_000);

    it("says so for it in the generation, and for no clock with enable windows", async () => {
        stub.empty = true;
        const { alternatives } = generateClockAlternatives(await military(), { logger: quiet });
        expectPrimaryEmptied();
        const listed = alternatives.filter(it => it.maker === PRIMARY && switchesNothing(it.result));
        expect(listed.length).toBeGreaterThan(0);
        expect(listed.map(it => it.ranking.no_enable_windows)).toEqual(listed.map(() => true));
        const windowed = alternatives.filter(it => Object.keys(it.result.clock_windows).length > 0);
        expect(windowed.length).toBeGreaterThan(0);
        expect(windowed.filter(it => "no_enable_windows" in it.ranking).map(it => it.id)).toEqual([]);
    }, 300_000);

    // control: no stub
    it("is not marked on any clock of the build as it is made", async () => {
        const { alternatives } = generateClockAlternatives(await military(), { logger: quiet });
        expect(alternatives.length).toBeGreaterThan(0);
        expect(alternatives.filter(it => "no_enable_windows" in it.ranking).map(it => it.id)).toEqual([]);
    }, 300_000);
});
