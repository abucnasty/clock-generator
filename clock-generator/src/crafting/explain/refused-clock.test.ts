import { describe, expect, it } from "vitest";
import type { ClockAssessment, ClockVerdict } from "../assessment";
import type { ClockInsight } from "./insights-core";
import { withLongerRun } from "./refused-clock";
import type { ClockRanking } from "../search";
import type { RatedClockLoss } from "../trial/selected-clock-check";
import { whyNotStableClockOf, whyNotStable } from "./why-not-stable";

const insight = (id: string): ClockInsight => ({ id, scope: "clock", title: id, what: "", why: "", explanation: "" });
const ranking: ClockRanking = { meets_target_rate: true, runs_fast: 0.0002, rate_off_target: 0, holds_expected_output: true, wake_ups_per_minute: 10, window_count: 4 };
const clock = {
    label: "Round robin", verdict: "stable" as ClockVerdict, ranking,
    assessment: { holds: true, items_per_second: 80, wake_ups_per_minute: 10, disturbance_trial: null, start_dependence: null } as ClockAssessment,
    qualification: { qualifies: true, labels: [] },
    insights: ["spare-time", "output-hand", "plan-versus-clock", "wake-ups"].map(insight),
};
const loss: RatedClockLoss = { start: "full", clock_tick: 900, output_items_per_window_cycle: 15.8403, expected_output_items: 16, items_per_second: 79.2, rate_off_target: -0.8 };

describe("a clock that the check of the selected clock refused", () => {
    it("is unstable at the rate it fell to, and says what it moved from a full build", () => {
        const refused = withLongerRun(clock, { answer: "falls_short", loss });
        expect(refused).toMatchObject({ verdict: "unstable", assessment: { holds: false, items_per_second: 79.2, wake_ups_per_minute: 10, longer_run: { loss } },
            qualification: { qualifies: false, failed_clause: "stability" } });
        expect(refused.ranking).toEqual({ meets_target_rate: false, recovery_untried: false, holds_expected_output: false, rate_off_target: -0.8, wake_ups_per_minute: 10, window_count: 4 });
        expect(refused.insights.map(it => it.id)).toEqual(["unstable", "output-hand", "wake-ups"]);
        expect(refused.insights[0]).toMatchObject({ title: "This clock underproduces",
            what: "Driven only by its enable windows, the build moved 15.84 of 16 items a window cycle on average over a long run. The run started with the build full and its output blocked." });
    });

    it("says no more than what it moved where it fell short from the start it is judged from", () => {
        expect(withLongerRun(clock, { answer: "falls_short", loss: { ...loss, start: "judged" } }).insights[0].what)
            .toBe("Driven only by its enable windows, the build moved 15.84 of 16 items a window cycle on average over a long run.");
    });

    it("counts a fluid setpoint in fluid", () => {
        const fluid = withLongerRun({ ...clock, assessment: { ...clock.assessment, product_kind: "fluid" as const } }, { answer: "falls_short", loss: { ...loss, start: "judged" } });
        expect(fluid.insights[0].what).toBe("Driven only by its enable windows, the build moved 15.84 of 16 fluid a window cycle on average over a long run.");
    });

    it("is the closest where no clock holds", () => {
        const refused = withLongerRun(clock, { answer: "falls_short", loss });
        const listed = whyNotStableClockOf({ ...refused, as_built: { holds: true, actual_output_items: 16, start_phases_checked: 12 }, expected_output_items: 16 });
        expect(whyNotStable([listed], 0, { target_items_per_second: 80, not_made: [] })!.message)
            .toContain("No clock holds the setpoint of 80 a second. The closest, Round robin, moves 79.2 a second, 0.8 under the target.");
    });
});

it("changes nothing of a clock whose check gave no answer but that it says so", () => {
    expect(withLongerRun(clock, { answer: "none" })).toEqual({ ...clock, assessment: { ...clock.assessment, longer_run: { answer: "none" } } });
});
