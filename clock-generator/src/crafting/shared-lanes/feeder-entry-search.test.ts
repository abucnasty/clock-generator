import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import type { Config } from "../../config";
import * as supply from "../../config/outside-supply";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { planClockAlternatives, runClockAlternativeTask } from "../alternatives/alternatives-plan";
import { runCoordinatedSourcesTask } from "../alternatives/alternatives-tasks";
import { COORDINATED_SOURCES_LABEL, TAKT_BATCHES } from "../alternatives/alternatives-types";
import { buildFeeders, verdictWithCopies, withBuildFeeders } from "./copies-verdict";
import { quiet } from "../generate-blueprint-test-helpers";
import type { LaneFeeders } from "./shared-lane-layout";
import { twoFoundries } from "../../../tests/configs/foundry-takers";

/** What the clock search's steps below saw of the build's feeders */
const seen = vi.hoisted(() => ({ stripped: [] as unknown[], judged: [] as unknown[], tried: [] as unknown[], cut: [] as unknown[],
    steps: [] as [string, unknown][], step: "", stop: false }));
const STOPPED = "the search stopped where it left out the outside supply";

// the strip of the outside supply, where every entry of the clock search starts: what the feeders are there, then a stop
vi.mock("../../config/outside-supply", async importOriginal => {
    const actual = await importOriginal<typeof import("../../config/outside-supply")>();
    const { buildFeeders: feeders } = await import("./copies-verdict");
    return {
        ...actual,
        withoutOutsideSupply: <C extends Config>(config: C): C => {
            if (seen.stop) {
                seen.stripped.push(feeders());
                throw new Error(STOPPED);
            }
            return actual.withoutOutsideSupply(config);
        },
    };
});
// the checks with the copies, as the generation's verdict makes them: what feeders they are given, and nothing run
vi.mock("./shared-lane-verdict", async importOriginal => {
    const actual = await importOriginal<typeof import("./shared-lane-verdict")>();
    return {
        ...actual,
        judgeSharedLanes: (...args: Parameters<typeof actual.judgeSharedLanes>) => {
            seen.judged.push(args[4]?.feeders);
            seen.steps.push([seen.step, args[4]?.feeders]);
            return { losses: [], fast_check_passes: true, simulated: false, longer_run: false, lanes: ["1/1", "1/2"] };
        },
    };
});
vi.mock("./shared-lane-trial", async importOriginal => {
    const actual = await importOriginal<typeof import("./shared-lane-trial")>();
    return {
        ...actual,
        copiesDisturbanceTrial: (...args: Parameters<typeof actual.copiesDisturbanceTrial>) => {
            seen.tried.push(args[5]);
            seen.steps.push([seen.step, args[5]]);
            return null;
        },
    };
});

// Coordinated Sources, where it makes its clock: its checks can all be answered by the run memo, and then judge nothing above
vi.mock("../candidates/coordinated-sources", async importOriginal => {
    const actual = await importOriginal<typeof import("../candidates/coordinated-sources")>();
    const { buildFeeders: feeders } = await import("./copies-verdict");
    return {
        ...actual,
        coordinatedSourcesClock: (...args: Parameters<typeof actual.coordinatedSourcesClock>) => {
            seen.steps.push([seen.step, feeders()]);
            return actual.coordinatedSourcesClock(...args);
        },
    };
});
// the cut of a repeated group: the generation asks it once whether there is one, and the region step makes it. The step ends there.
vi.mock("../alternatives/region-layer", async importOriginal => {
    const actual = await importOriginal<typeof import("../alternatives/region-layer")>();
    const { buildFeeders: feeders } = await import("./copies-verdict");
    return {
        ...actual,
        regionCutOf: (...args: Parameters<typeof actual.regionCutOf>) => {
            seen.cut.push(feeders());
            return seen.cut.length > 1 ? null : actual.regionCutOf(...args);
        },
    };
});

const lanesOf = (feeders: unknown) => [...(feeders as LaneFeeders | undefined)?.keys() ?? []].sort();

describe("the clock search of a build that states its feeders (#737)", () => {
    let sample: Config;
    beforeAll(async () => {
        sample = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
    });
    beforeEach(() => {
        seen.stripped.length = seen.judged.length = seen.tried.length = seen.cut.length = seen.steps.length = 0;
        seen.stop = false;
    });

    it("keeps the given build's feeders from every entry on, where it clocks the build without its outside supply", () => {
        seen.stop = true;
        const none = {} as never;
        expect(() => generateClockAlternatives(sample, { logger: quiet })).toThrow(STOPPED);
        expect(() => planClockAlternatives(sample, { logger: quiet })).toThrow(STOPPED);
        expect(() => runClockAlternativeTask(sample, none, "task", { logger: quiet })).toThrow(STOPPED);
        expect(() => runCoordinatedSourcesTask(sample, none, { logger: quiet })).toThrow(STOPPED);
        expect(seen.stripped.map(lanesOf)).toEqual([["1/1", "1/2"], ["1/1", "1/2"], ["1/1", "1/2"], ["1/1", "1/2"]]);
        expect(buildFeeders()).toBeUndefined();
    });

    it("judges a clock with the copies, and tries it on them, on lanes the feeders put the items on", () => {
        const clocked = supply.withoutOutsideSupply(sample);
        const clock = { config: clocked, windows: { "inserter:1": [{ start: 1, end: 24 }], "inserter:2": [{ start: 0, end: 3 }] }, window_cycle_ticks: 72, expected_output_items: 64 };
        withBuildFeeders(sample, () => verdictWithCopies(clock, () => true, true, "fed", quiet));
        expect(seen.judged.map(lanesOf)).toEqual([["1/1", "1/2"]]);
        expect(seen.tried.map(lanesOf)).toEqual([["1/1", "1/2"]]);
        // outside a generation of the build, the same clock is judged on the flow at the lanes' capacity
        verdictWithCopies(clock, () => true, true, "bare", quiet);
        expect(seen.judged.slice(1)).toEqual([undefined]);
    });

    it("judges every clock of a whole generation on the lanes the feeders put the items on, the first one and Coordinated Sources too", () => {
        generateClockAlternatives({ ...sample, overrides: { ...sample.overrides, search_for_fewer_wake_ups: true } }, { logger: quiet, search_stage: "full", onProgress: progress => { seen.step = progress.step; } });
        expect(seen.steps.map(([step]) => step)).toEqual(expect.arrayContaining([TAKT_BATCHES, COORDINATED_SOURCES_LABEL]));
        expect(seen.steps.filter(([, feeders]) => lanesOf(feeders).join() !== "1/1,1/2")).toEqual([]);
    }, 60_000);

    it("cuts a repeated group in the region step with the whole build's feeders kept", async () => {
        const build = await twoFoundries();
        const belt = build.belts.find(it => it.lanes[0].ingredient !== null && build.inserters.some(arm => arm.source.type === "belt" && arm.source.id === it.id)
            && !build.inserters.some(arm => arm.sink.type === "belt" && arm.sink.id === it.id))!;
        const CHEST = 99;
        build.chests = [...build.chests ?? [], { ...sample.chests![0], id: CHEST }];
        build.inserters.push({ ...sample.inserters.find(arm => arm.source.type === "chest")!, id: CHEST, source: { type: "chest", id: CHEST },
            sink: { type: "belt", id: belt.id, drop: { lane: 1, position: 0 } } } as Config["inserters"][number]);
        generateClockAlternatives({ ...build, overrides: { ...build.overrides, search_for_fewer_wake_ups: true } }, { logger: quiet, search_stage: "full" });
        expect(seen.cut).toHaveLength(2);
        expect(seen.cut.map(lanesOf)).toEqual([[`${belt.id}/1`], [`${belt.id}/1`]]);
    }, 60_000);
});
