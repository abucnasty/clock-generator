import { describe, expect, it } from "vitest";
import { automationRow } from "../../test-data/automation-row";
import type { Config } from "../../config";
import { OpenRange } from "../../data-types";
import type { ClockAlternative } from "../alternatives/alternatives-types";
import { FindPreviewTracker, type FindPreviewEvent, type FindPreviewId, type FindWithdrawal } from "./find-preview-events";
import { inFindMaker, noteFindJudgement, observeFindProduction, publishFindRun, withFindPreview, withFindProductionTrial, withdrawFindMaker } from "./find-production-preview";
import type { AsBuiltStabilityCheck } from "../assessment";

const candidate = (task: string, attempt: number, windows = "drill:1@0-4"): FindPreviewId => ({ run: "a", pass: 0, task, attempt, windows });
const issue = (id: FindPreviewId): FindPreviewEvent => ({ type: "issued", id, copies: 1, items_per_second: 2, ticks: 500 });

const build = automationRow({ machines: 9, pitch: 9 });
const config = { ...build, belts: [], inserters: [], setpoint: { ...build.setpoint, copies: 1, items_per_second: 2 } };
const built: Config = { ...config, inserters: [{ ...build.inserters[0], id: 1, overrides: {
    enable_control: { mode: "CLOCKED", ranges: [{ start: 2, end: 6 }] },
} }] };
const windows = new Map([["inserter:1", [new OpenRange(0, 4)]]]);
const sample = { keeps_up: true, output_items_per_window_cycle: 2, built };
const check = {} as AsBuiltStabilityCheck;

function observe(maker: string, measured: Parameters<typeof observeFindProduction>[4] = sample): void {
    inFindMaker(maker, () => withFindProductionTrial(() => observeFindProduction(check, config, 60, windows, measured)));
}

describe("Find maker observations", () => {
    it("issues on the measured long run with the candidate's actual windows and one-copy rate", () => {
        const events: FindPreviewEvent[] = [];
        withFindPreview({ run: "a", task: "primary", onPreview: event => events.push(event) }, () => {
            observe("pitch_pickups", null);
            observe("pitch_pickups", { ...sample, keeps_up: false });
            observe("pitch_pickups", { ...sample, output_items_per_window_cycle: 3 });
            observe("pitch_pickups", { ...sample, built: { ...built, inserters: [] } });
            observe("pitch_pickups");
            expect(events).toEqual([{ ...issue(candidate("primary", 1, '[60,[["inserter:1",[[0,4]]]]]')), ticks: null }]);
        });
    });

    it("keeps the first maker's preview when another maker in the same worker task throws or issues", () => {
        const events: FindPreviewEvent[] = [];
        withFindPreview({ run: "a", task: "primary", onPreview: event => events.push(event) }, () => {
            observe("pitch_pickups");
            withdrawFindMaker("other", "exception");
            observe("other");
            observe("pitch_pickups");
            expect(events.map(event => [event.type, event.id.task, event.id.attempt])).toEqual([
                ["issued", "primary", 1], ["issued", "primary", 2], ["withdrawn", "primary", 1], ["issued", "primary", 3],
            ]);
        });
    });

    it.each([["shared losses", "unstable"], ["no recovery", "no recovery"],
        ["start failed", "unstable"], ["checks incomplete", "unstable"]] as const)("publishes a withdrawal for %s", (reason, verdict) => {
        const events: FindPreviewEvent[] = [];
        withFindPreview({ run: "a", onPreview: event => events.push(event) }, () => {
            observe("pitch_pickups");
            const result = { clock_windows: { "inserter:1": [{ start: 0, end: 4 }] },
                simulation_duration: { ticks: 60 }, stability_check: { as_built: check } } as unknown as ClockAlternative["result"];
            noteFindJudgement(result, () => config);
            const assessment = { holds: true, disturbance_trial: null,
                ...(reason === "shared losses" && { shared_lane_losses: [{}] }),
                ...(reason === "start failed" && { start_dependence: { verdict: "start-dependent" } }),
            } as ClockAlternative["assessment"];
            const clock = { id: "pitch_pickups", result, ranking: { meets_target_rate: true }, assessment, verdict } as ClockAlternative;
            publishFindRun({ signature: "a", alternatives: [clock] });
            expect(events[1]).toMatchObject({ type: "withdrawn", id: events[0].id, reason });
        });
    });

    it("treats an unavailable judging configuration as unknown", () => {
        const examined: unknown[] = [];
        withFindPreview({ run: "a", onExamined: event => examined.push(event) }, () => {
            const result = { clock_windows: {}, simulation_duration: { ticks: 60 }, stability_check: {} } as ClockAlternative["result"];
            noteFindJudgement(result, () => { throw new Error("wiring unavailable"); });
            const clock = { id: "pitch_pickups", result, ranking: { meets_target_rate: true }, verdict: "stable",
                assessment: { holds: true, disturbance_trial: { survives: true } } } as ClockAlternative;
            publishFindRun({ signature: "a", alternatives: [clock] });
            expect(examined).toEqual([{ id: "pitch_pickups", qualifies: false, failed_clause: "topology_unknown", windows: "[60,[]]" }]);
        });
    });
});

describe("production previews", () => {
    it("keeps each candidate separate when a different task finishes first", () => {
        const a = candidate("Pitch Pickups", 1);
        const b = candidate("Time-Study Windows", 1);
        const tracker = new FindPreviewTracker();
        tracker.accept(issue(a));
        tracker.accept(issue(b));
        tracker.accept({ type: "promoted", id: b, clock: "time_study_windows", ticks: 900 });
        expect(tracker.entries()).toEqual([issue(a)]);
    });

    it("retains a withdrawal through a retry of the same task and windows", () => {
        const first = candidate("Pitch Pickups", 1);
        const retry = candidate("Pitch Pickups", 2);
        const tracker = new FindPreviewTracker();
        tracker.accept(issue(first));
        tracker.accept({ type: "withdrawn", id: first, reason: "replaced" });
        tracker.accept(issue(retry));
        tracker.accept({ type: "promoted", id: first, clock: "pitch_pickups", ticks: 900 });
        expect(tracker.entries()).toEqual([{ ...issue(first), reason: "replaced" }, issue(retry)]);
        tracker.accept({ type: "promoted", id: retry, clock: "pitch_pickups", ticks: 1100 });
        expect(tracker.entries()).toEqual([{ ...issue(first), reason: "replaced" }]);
    });

    it.each<FindWithdrawal>(["replaced", "dropped", "loop changed", "export changed", "deduplicated", "stopped", "stale worker",
        "exception", "shared losses", "no recovery", "start failed", "checks incomplete", "skipped"])("keeps the preview in place when withdrawn: %s", reason => {
        const id = candidate("Pitch Pickups", 1);
        const tracker = new FindPreviewTracker();
        tracker.accept(issue(id));
        tracker.accept({ type: "withdrawn", id, reason });
        expect(tracker.entries()).toEqual([{ ...issue(id), reason }]);
    });
});
