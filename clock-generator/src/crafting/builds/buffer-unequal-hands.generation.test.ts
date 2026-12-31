import { expect, it } from "vitest";
import { gearsThroughBuffer } from "../../../tests/configs/gears-through-buffer";
import type { Config } from "../../config/schema";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { quiet } from "../generate-blueprint-test-helpers";
import { leaveOutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

const clocksOf = (config: Config) => generateClockAlternatives(config, { logger: quiet }).alternatives
    .map(it => ({ id: it.id, verdict: it.verdict, ticks: it.result.simulation_duration.ticks, meets_target_rate: it.ranking.meets_target_rate }));

const buffers = ["car", "buffer-chest"] as const;

it.each(buffers.flatMap(buffer => [[12], [12, 12], [16, 12]].map(hands => ({ buffer, hands }))))(
    "makes a stable clock at the target where hands of $hands fill a $buffer and a hand of 16 empties it", ({ buffer, hands }) => {
        // 16 is 4/3 hands of 12: three output cycles of 960 ticks
        expect(clocksOf(gearsThroughBuffer(buffer, hands))).toContainEqual(
            expect.objectContaining({ verdict: "stable", ticks: 2880, meets_target_rate: true }));
    });

it.each(buffers)("keeps the clocks of a %s filled and emptied by hands of 16", buffer => {
    expect(clocksOf(gearsThroughBuffer(buffer, [16]))).toEqual([
        { id: "takt_batches_observed", verdict: "stable", ticks: 960, meets_target_rate: true },
        { id: "time_division_windows", verdict: "unstable", ticks: 960, meets_target_rate: false },
        { id: "takt_batches_observed_swings_2", verdict: "unstable", ticks: 1920, meets_target_rate: false },
        { id: "pitch_pickups", verdict: "stable", ticks: 960, meets_target_rate: true },
    ]);
});

// 16 crafts at +6% are 16.96 gears, 53/50 of an output hand
it("lists the clock with fractional swings of a machine with a productivity of 6%", () => {
    expect(clocksOf(gearsThroughBuffer("car", [16], 6))).toContainEqual(expect.objectContaining({ id: "euclidean_swings", ticks: 50_880 }));
});
