import path from "path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadConfigFromFile } from "../../config/loader";
import { config_paths } from "../../config/config-paths";
import type { Config } from "../../config/schema";
import { buildRegionsOf, firstOrbitOf } from "./build-regions";
import { regionsJoinedInsights } from "../explain/insights";

const notices = (config: Config) => regionsJoinedInsights(config, buildRegionsOf(config));

/** The utility science 320 build with its output inserters moved: `belts` sends each output inserter to a belt */
function withOutputs(config: Config, belts: Record<number, number>, change?: (config: Config) => void): Config {
    const moved = structuredClone(config);
    for (const inserter of moved.inserters) {
        const belt = belts[inserter.id!];
        if (belt !== undefined && inserter.sink.type === "belt") inserter.sink = { ...inserter.sink, id: belt };
    }
    change?.(moved);
    const on = (end: Pick<Config["inserters"][number]["sink"], "type" | "id">, id: number) => end.type === "belt" && end.id === id;
    moved.belts = moved.belts.filter(belt => moved.inserters.some(it => on(it.sink, belt.id) || on(it.source, belt.id)));
    return moved;
}

describe("the notice where repeated groups of machines are joined by a lane", () => {
    let utility: Config;
    beforeAll(async () => {
        utility = await loadConfigFromFile(config_paths.UTILITY_SCIENCE_320_METERED_TAKERS);
    });

    // the groups now share the lane out: the finder gives them an orbit, so the notice is not given
    it("is not given where the output inserters of both groups drop onto one lane: the groups share it", () => {
        const one_lane = withOutputs(utility, { 11: 4, 18: 4, 19: 4 });
        expect(firstOrbitOf(buildRegionsOf(one_lane))?.shared_lanes).toEqual(["belt:4/lane:1"]);
        expect(notices(one_lane)).toEqual([]);
    });

    it("is not given where each of two output belts has inserters of both groups: the groups share both", () => {
        const two_belts = withOutputs(utility, { 1: 4, 11: 4, 4: 3, 13: 3, 18: 3, 19: 3 }, config => {
            const belt = config.belts.find(it => it.id === 4)!;
            belt.lanes = [belt.lanes[0], { ...belt.lanes[0] }];
        });
        expect(firstOrbitOf(buildRegionsOf(two_belts))?.shared_lanes).toEqual(["belt:3/lane:1", "belt:4/lane:1"]);
        expect(notices(two_belts)).toEqual([]);
    });

    it("is not given where the finder finds the repeated groups", async () => {
        expect(notices(utility)).toEqual([]);
        expect(notices(await loadConfigFromFile(config_paths.GRENADE_240_FILLS_BELT_EXACTLY))).toEqual([]);
    });

    // the slow assemblers' build does not convert, and its groups now share the lane they drop on: the finder gives them an orbit
    it("is not given where the build converts to one unit with copies, nor where its groups share the lane they drop on", async () => {
        const fixture = (name: string) => loadConfigFromFile(path.join(__dirname, "..", "..", "config", "fixtures", name));
        expect(notices(await fixture("grenade-240-seven-units.json"))).toEqual([]);
        const slow = await fixture("grenade-240-seven-units-slow-assemblers.json");
        expect(firstOrbitOf(buildRegionsOf(slow))?.shared_lanes).toBeDefined();
        expect(notices(slow)).toEqual([]);
    });

    it("is still given where the groups that drop onto one lane cannot share one clock: a foundry too slow for its group's share", () => {
        const slowed = withOutputs(utility, { 11: 4, 18: 4, 19: 4 }, config => {
            config.machines.find(it => it.id === 7)!.crafting_speed = 80;
        });
        expect(buildRegionsOf(slowed).orbits).toBeNull();
        const [notice, ...more] = notices(slowed);
        expect(more).toEqual([]);
        expect(notice.title).toBe("Lane 1 of belt 4 keeps the repeated groups of machines from sharing one clock");
        expect(notice.what).toBe("The build has groups of machines that repeat, but inserters 1, 4, 11, 13, 18 and 19 of more than one group drop onto lane 1 of belt 4. "
            + "So the generator plans the build as one group.");
    });
});
