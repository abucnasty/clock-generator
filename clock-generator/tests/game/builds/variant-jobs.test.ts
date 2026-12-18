import {describe, expect, test} from "vitest";
import {config_paths} from "../../../src/config/config-paths";
import {loadConfigFromFile} from "../../../src/config/loader";
import {laneFactsOfConfig} from "../../../src/entities/traits/build-traits";
import {variantJobs} from "./variant-jobs";

describe("the variants of the blast (variant-jobs.ts)", () => {
    const jobs = variantJobs();

    test("each variant has a name of its own, and says which test or game recording it is for", () => {
        expect(new Set(jobs.map(it => it.name)).size).toBe(jobs.length);
        for (const job of jobs) {
            expect(job.name, "a name that says the sample and what is set on it").toMatch(/^[A-Z0-9_]+$/);
            expect(job.qualifies.trim(), job.name).not.toBe("");
        }
    });

    test("backed-up variants default unstated lanes to dead ends and preserve empty-lane inheritance", async () => {
        for (const job of jobs) {
            const config = await job.config();
            expect(config.machines.length, job.name).toBeGreaterThan(0);
            expect(Object.keys(config.overrides ?? {}), job.name).not.toContain("backed_up_belts");
            if (!job.name.endsWith("_BACKED_UP")) continue;
            const sample = await loadConfigFromFile(config_paths[job.name.replace(/_BACKED_UP$/, "").replace(/_JELLY_HANDS_15$/, "") as keyof typeof config_paths]);
            const unstated = sample.belts.flatMap(belt => belt.lanes.map((lane, index) => ({ belt: belt.id, index, lane, other: belt.lanes[1 - index] })))
                .filter(({ lane }) => lane.lane_end === undefined && !("consumption_per_second" in lane && lane.consumption_per_second !== undefined));
            expect(unstated.length, job.name).toBeGreaterThan(0);
            const facts = laneFactsOfConfig(config);
            for (const { belt, index, lane, other } of unstated) {
                const variant_lane = config.belts.find(it => it.id === belt)!.lanes[index];
                const label = `${job.name} belt ${belt} lane ${index + 1}`;
                if (lane.ingredient === null && other.ingredient !== null) {
                    expect(variant_lane.lane_end, label).toBeUndefined();
                    const ends = facts.lanesOf(belt);
                    expect(ends[index].lane_end, label).toEqual(ends[1 - index].lane_end);
                } else {
                    expect(variant_lane.lane_end?.kind, label).toBe("dead_end");
                }
            }
        }
    });
});
