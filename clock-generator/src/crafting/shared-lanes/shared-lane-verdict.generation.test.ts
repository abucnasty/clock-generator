import path from "path";
import { beforeAll, describe, expect, it } from "vitest";
import { ClockAlternativesResult } from "../alternatives/alternatives-types";
import { planClockAlternatives, runClockAlternativeTask } from "../alternatives/alternatives-plan";
import { combineClockAlternativeRuns } from "../search";
import { loadConfigFromFile } from "../../config/loader";
import { Config } from "../../config/schema";
import { quiet } from "../generate-blueprint-test-helpers";
import type { SharedLaneLoss } from "./shared-lane-verdict-types";
import { isNotChecked } from "../assessment";

/** The config with the lanes it names (by "belt/lane") stated as dead ends, and their belts stating that their items move east */
function deadEnded(config: Config, lanes: string[], flow_direction?: 4): Config {
    const named = (belt_id: number, lane: number) => lanes.includes(`${belt_id}/${lane}`);
    return { ...config, belts: config.belts.map(belt => ({ ...belt,
        ...(flow_direction !== undefined && belt.lanes.some((_, index) => named(belt.id, index + 1)) && { flow_direction }),
        lanes: belt.lanes.map((lane, index) => named(belt.id, index + 1) ? { ...lane, lane_end: { kind: "dead_end" } } : lane) as typeof belt.lanes })) };
}

// abucnasty's chemical science build: 5.5 copies on two input belts that run east and end in an underground entrance
// with no exit, so all four input lanes are dead ends. In the game Takt Batches made 22, 12 and 30 of 32 on the third
// machine along the circuit lane (copy 2's first); Time-Study Windows and Euclidean Swings held on every machine. The three
// are made here, each by its task.
describe("the copies of a build that share dead-ended lanes", () => {
    let generated: Pick<ClockAlternativesResult, "alternatives" | "selected_index">;
    beforeAll(async () => {
        const config = await loadConfigFromFile(path.join(__dirname, "..", "fixtures", "chemical-science-120-5.5-copies-one-circuit-lane.json"));
        const dead_ended = deadEnded(config, ["1/1", "1/2", "2/1", "2/2"], 4);
        const { primary, context } = planClockAlternatives(dead_ended, { logger: quiet });
        generated = combineClockAlternativeRuns([primary, ...["fractional", "derived"].map(id => runClockAlternativeTask(dead_ended, context, id, { logger: quiet }))],
            alternative => alternative.ranking);
    });
    const alternative = (id: string) => generated.alternatives.find(it => it.id === id)!;

    it("make a clock unstable under which a copy loses swings on the lane, naming the lane and the copy", () => {
        const takt = alternative("takt_batches_observed");
        expect(takt.verdict).toBe("unstable");
        const losses = (takt.assessment.shared_lane_losses ?? []).filter((loss): loss is SharedLaneLoss => !isNotChecked(loss));
        expect(losses).toHaveLength(takt.assessment.shared_lane_losses?.length ?? 0);
        expect(new Set(losses.map(loss => loss.copy))).toEqual(new Set([2]));
        expect(losses.slice(0, 1).map(loss => [loss.belt_id, loss.lane, loss.copy, loss.inserter_id])).toEqual([[2, 1, 2, 3]]);
        expect(takt.description).toContain("It is not stable on a lane its copies share. The advanced circuit lane ends in a dead end. The 5.5 copies take "
            + "advanced circuit from it. When the belt flows east, copy 2 from the entry does not get sufficient items.");
    });

    it("keep the clocks that held on the build in the game, and select a stable one", () => {
        for (const id of ["euclidean_swings", "time_study_windows"]) {
            expect([id, alternative(id).verdict, alternative(id).assessment.shared_lane_losses]).toEqual([id, "stable", undefined]);
        }
        const selected = generated.alternatives[generated.selected_index];
        expect(selected.verdict).toBe("stable");
        expect(selected.assessment.shared_lane_losses).toBeUndefined();
    });
});

// The swings a loss on the automation science 240 build's shared lanes counts, and the logistic science 240 clock that holds on its
// dead-ended feed lanes, are checks of those jobs in the record (tests/game/builds/job-checks/samples.ts).
