import path from "path";
import { beforeAll, describe, expect, it } from "vitest";
import { ClockAlternativesResult } from "./alternatives-types";
import { generateClockAlternatives } from "./alternatives";
import { loadConfigFromFile } from "../config/loader";
import { config_paths } from "../config/config-paths";
import { Config } from "../config/schema";
import { quiet } from "./generate-blueprint-test-helpers";
import type { SharedLaneLoss } from "./shared-lane-verdict-types";
import { isNotChecked } from "./assessment";

/** The config with the lanes it names (by "belt/lane") stated as dead ends, and their belts stating that their items move east */
function deadEnded(config: Config, lanes: string[], flow_direction?: 4): Config {
    const named = (belt_id: number, lane: number) => lanes.includes(`${belt_id}/${lane}`);
    return { ...config, belts: config.belts.map(belt => ({ ...belt,
        ...(flow_direction !== undefined && belt.lanes.some((_, index) => named(belt.id, index + 1)) && { flow_direction }),
        lanes: belt.lanes.map((lane, index) => named(belt.id, index + 1) ? { ...lane, lane_end: { kind: "dead_end" } } : lane) as typeof belt.lanes })) };
}

// abucnasty's chemical science build: 5.5 copies on two input belts that run east and end in an underground entrance
// with no exit, so all four input lanes are dead ends. In the game Takt Batches made 22, 12 and 30 of 32 on the third
// machine along the circuit lane (copy 2's first); Time-Study Windows and Euclidean Swings held on every machine.
describe("the copies of a build that share dead-ended lanes", () => {
    let generated: ClockAlternativesResult;
    beforeAll(async () => {
        const config = await loadConfigFromFile(path.join(__dirname, "fixtures", "chemical-science-120-5.5-copies-one-circuit-lane.json"));
        generated = generateClockAlternatives(deadEnded(config, ["1/1", "1/2", "2/1", "2/2"], 4), { logger: quiet });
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
        expect(generated.why_not_stable ?? null).toBeNull();
    });
});

// LOGISTIC_SCIENCE_240: one row of the build in the game is 11 copies 6 tiles apart on a feed belt whose two lanes dead-end,
// taken at 120 of 120 a second each. The recommended clock (4 output swings a window cycle of 176 ticks) moved 704 packs
// in every one of 21 window cycles in each row.
describe("the logistic science build with its feed lanes stated as dead ends", () => {
    it("selects the clock recorded on it, which holds on every copy", async () => {
        const config = deadEnded(await loadConfigFromFile(config_paths.LOGISTIC_SCIENCE_240), ["2/1", "2/2"]);
        const generated = generateClockAlternatives(config, { logger: quiet });
        const selected = generated.alternatives[generated.selected_index];
        expect([selected.id, selected.verdict, selected.result.simulation_duration.ticks, selected.result.used_terminal_swing_count])
            .toEqual(["takt_batches_observed", "stable", 176, 4]);
        expect(selected.assessment.shared_lane_losses).toBeUndefined();
    });
});

// The swings a loss on the automation science 240 build's shared lanes counts are checks of that job in the record
// (tests/game/builds/job-checks/samples.ts), and the 245 s generation of CHEMICAL_SCIENCE_240_SHARED_FOUNDRY without its
// lane facts is in composed-clock-not-stable-on-shared-lane.generation.test.ts: no file holds more than one long generation.
