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
            what: "Driven only by its enable windows, the build moved 15.84 of 16 items a period on average over a long run. The run started with the build full and its output blocked." });
    });

    it("says no more than what it moved where it fell short from the start it is judged from", () => {
        expect(withLongerRun(clock, { answer: "falls_short", loss: { ...loss, start: "judged" } }).insights[0].what)
            .toBe("Driven only by its enable windows, the build moved 15.84 of 16 items a period on average over a long run.");
    });

    it("counts a fluid setpoint in fluid", () => {
        const fluid = withLongerRun({ ...clock, assessment: { ...clock.assessment, product_kind: "fluid" as const } }, { answer: "falls_short", loss: { ...loss, start: "judged" } });
        expect(fluid.insights[0].what).toBe("Driven only by its enable windows, the build moved 15.84 of 16 fluid a period on average over a long run.");
    });

    it("names the export belt that is short where the clock makes its output, and no window that holds back the output", () => {
        const circuits = { belt_id: 3, item: { name: "electronic-circuit", quality: "normal" } as const, item_label: "electronic circuit",
            expected_per_second: 2, delivered_per_second: 2 / 3, inserter_ids: [5] };
        const refused = withLongerRun(clock, { answer: "falls_short", loss: { ...loss, output_items_per_window_cycle: 16, items_per_second: 80, rate_off_target: 0, export_shortfalls: [circuits] } },
            { why: "Your own enable windows are short.", explanation: "Make them wider." });
        expect(refused).toMatchObject({ verdict: "unstable", ranking: { meets_target_rate: false }, assessment: { holds: false, items_per_second: 80 } });
        expect(refused.insights[0]).toMatchObject({ title: "This clock leaves an export belt short",
            what: "Driven only by its enable windows, the build made its output, but belt 3 got 0.67 a second of electronic circuit on average over a long run, "
                + "and 2 a second is taken off it. The run started with the build full and its output blocked." });
        expect(refused.insights[0].own_windows_short).toBeUndefined();
        const listed = whyNotStableClockOf({ ...refused, as_built: { holds: true, actual_output_items: 16, start_phases_checked: 12 }, expected_output_items: 16 });
        expect(whyNotStable([listed], 0, { target_items_per_second: 80, not_made: [] })).toEqual({ cause: "export belt short",
            message: "The recommended clock (Round robin) moves 80 a second, but Belt 3 gets 0.67 a second of electronic circuit, and 2 a second is taken off it (inserter 5 fills it)." });
    });

    it("names every belt of a product on several, and what the build takes back", () => {
        const sticks = { belt_id: 2, belt_ids: [2, 3], item: { name: "iron-stick", quality: "normal" } as const, item_label: "iron stick",
            expected_per_second: 8, delivered_per_second: 7, inserter_ids: [4, 5], taker_ids: [6] };
        const refused = withLongerRun(clock, { answer: "falls_short", loss: { ...loss, start: "judged", output_items_per_window_cycle: 16, items_per_second: 80, rate_off_target: 0, export_shortfalls: [sticks] } });
        expect(refused.insights[0].what).toBe("Driven only by its enable windows, the build made its output, but belts 2 and 3 got 7 a second of iron stick together "
            + "on average over a long run, and 8 a second is taken off them. This leaves out what the build takes back itself (inserter 6).");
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
