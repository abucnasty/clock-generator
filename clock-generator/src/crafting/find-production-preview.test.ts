import { describe, expect, it } from "vitest";
import { FindPreviewTracker, type FindPreviewEvent, type FindPreviewId, type FindWithdrawal } from "./find-production-preview";

const candidate = (task: string, attempt: number, windows = "drill:1@0-4"): FindPreviewId => ({ run: "a", pass: 0, task, attempt, windows });
const issue = (id: FindPreviewId): FindPreviewEvent => ({ type: "issued", id, copies: 1, items_per_second: 2, ticks: 500 });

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
        "exception", "shared losses", "no recovery", "start failed", "checks incomplete"])("keeps the preview in place when withdrawn: %s", reason => {
        const id = candidate("Pitch Pickups", 1);
        const tracker = new FindPreviewTracker();
        tracker.accept(issue(id));
        tracker.accept({ type: "withdrawn", id, reason });
        expect(tracker.entries()).toEqual([{ ...issue(id), reason }]);
    });
});
