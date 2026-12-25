import { describe, expect, it } from "vitest";
import { automationRow } from "../../test-data/automation-row";
import type { SerializableClockWindows } from "../clock/clock";
import { noteMakerCopiesVerdict, verdictWithCopies, type ClockOnCopies, type CopiesChecks, type VerdictWithCopies } from "./copies-verdict";
import { judgedConfigHashOf } from "./judged-config-hash";
import { emitLaneCheck, laneCheckObserved, withLaneCheckObserver, withLaneCheckScope, type LaneCheckEvent } from "./lane-check-observer";
import { judgeSharedLanes } from "./shared-lane-verdict";
import { type SharedLaneLoss } from "./shared-lane-verdict-types";

const quiet = { log: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

// nine automation science machines of one copy on one belt (judged-config-hash.test.ts): the lanes the input inserters take from are shared
const config = { ...automationRow({ machines: 9, pitch: 9 }), overrides: { terminal_swing_count: 1 } };
const inputs = Array.from({ length: 9 }, (_, index) => [`inserter:${2 * index + 1}`, [{ start: 1, end: 24 }]] as const);
const outputs = Array.from({ length: 9 }, (_, index) => [`inserter:${2 * index + 2}`, [{ start: 0, end: 3 }, { start: 36, end: 39 }]] as const);
const windows: SerializableClockWindows = Object.fromEntries([...inputs, ...outputs]);
const clock: ClockOnCopies = { config, windows, window_cycle_ticks: 72, expected_output_items: 1 };

/** The events of `work` with an observer that keeps them */
function watched(work: () => void): LaneCheckEvent[] {
    const events: LaneCheckEvent[] = [];
    withLaneCheckObserver(event => { events.push(event); }, quiet, work);
    return events;
}

/** The checks as the generator makes them, the lanes judged as they are */
const judged: CopiesChecks["sharedLanes"] = (on, at, cycle, logger) => judgeSharedLanes(on, at, cycle, logger);

describe("the observer of the checks of the shared lanes", () => {
    it("is off unless one is given, and makes no event then", () => {
        expect(laneCheckObserved()).toBe(false);
        let made = 0;
        emitLaneCheck(() => { made++; return { clock_id: "", maker: "", judged_config_sha256: "", outcome: "null", rows: [] }; });
        expect(made).toBe(0);
        // a maker's verdict is not read where none watches
        const unread = { get lane_check(): never { throw new Error("read"); } } as unknown as VerdictWithCopies;
        expect(() => noteMakerCopiesVerdict("Coordinated Sources", clock, unread, quiet)).not.toThrow();
    });

    it("gives each event the scope it was made in: main by default, the inner scope inside one, the outer after it", () => {
        const on = (event: LaneCheckEvent) => { scopes.push(event.scope); };
        const scopes: string[] = [];
        const emit = () => emitLaneCheck(() => ({ clock_id: "c", maker: "m", judged_config_sha256: "h", outcome: "null", rows: [] }));
        withLaneCheckObserver(on, quiet, () => {
            emit();
            withLaneCheckScope("region_cut", () => {
                emit();
                // a generation inside another with the same observer keeps the scope it is in
                withLaneCheckObserver(on, quiet, emit);
                withLaneCheckScope("internal", emit);
                emit();
            });
            emit();
        });
        expect(scopes).toEqual(["main", "region_cut", "region_cut", "internal", "region_cut", "main"]);
        expect(laneCheckObserved()).toBe(false);
    });

    it("gives the observer a copy: what it changes reaches nothing else", () => {
        const rows = [{ belt_id: 1 }] as unknown as LaneCheckEvent["rows"];
        withLaneCheckObserver(event => { (event.rows[0] as { belt_id: number }).belt_id = 9; }, quiet,
            () => emitLaneCheck(() => ({ clock_id: "c", maker: "m", judged_config_sha256: "h", outcome: "rows", rows })));
        expect(rows[0].belt_id).toBe(1);
    });

    it("logs an observer that throws, and the work goes on", () => {
        const errors: string[] = [];
        const done = withLaneCheckObserver(() => { throw new Error("the observer broke"); }, { ...quiet, error: (...messages: unknown[]) => { errors.push(String(messages[0])); } },
            () => { emitLaneCheck(() => ({ clock_id: "c", maker: "m", judged_config_sha256: "h", outcome: "null", rows: [] })); return "done"; });
        expect(done).toBe("done");
        expect(errors).toEqual(["The observer of the lane checks failed: the observer broke"]);
    });
});

describe("the event of a maker's own check of the copies", () => {
    it("is that one copy does not hold, with no row and the hash of what the check would have been given, where the maker made no verdict", () => {
        const events = watched(() => withLaneCheckScope("internal", () => noteMakerCopiesVerdict("Coordinated Sources", clock, null, quiet)));
        expect(events).toEqual([{ scope: "internal", clock_id: expect.stringMatching(/^\[72,/), maker: "Coordinated Sources",
            ...judgedConfigHashOf({ config, windows, window_cycle: 72 }), outcome: "null", null_reason: "one_copy_does_not_hold", rows: [] }]);
        expect(events[0].judged_config_sha256).toMatch(/^[0-9a-f]{64}$/);
    });

    it("gives the rows of a verdict that holds, with its hash, and no cause", () => {
        const verdict = verdictWithCopies(clock, () => false, false, "Coordinated Sources", quiet, { sharedLanes: judged, trials: () => null });
        const [event] = watched(() => noteMakerCopiesVerdict("Coordinated Sources", clock, verdict, quiet));
        expect(verdict.holds).toBe(true);
        expect([event.outcome, event.copies_failure_cause, event.null_reason]).toEqual(["rows", undefined, undefined]);
        expect(event.rows.length).toBeGreaterThan(0);
        expect(event.judged_config_sha256).toBe(verdict.judgedConfig().judged_config_sha256);
        expect(event.judged_config_sha256).toBe(judgedConfigHashOf({ config, windows, window_cycle: 72 }).judged_config_sha256);
    });

    it("gives the failing rows of a verdict with a loss on a shared lane, with that cause, never an empty event", () => {
        const lossy: CopiesChecks = {
            sharedLanes: (...args) => {
                const judgement = judged(...args);
                const lane = judgement.lanes[0];
                const [belt_id, lane_number] = lane.split("/").map(Number);
                const layout = judgement.provenance!.row_layouts[lane][0];
                const loss: SharedLaneLoss = { belt_id, lane: lane_number, lane_end: layout.run_as, run_as: layout.run_as,
                    item: config.belts.find(belt => belt.id === belt_id)!.lanes[lane_number - 1].ingredient!, copies: layout.copies, copy: 1,
                    inserter_id: Number(layout.members[0].takers[1].split(":")[1]), items: 40, alone_items: 48, swings: 10, alone_swings: 12, short_swings: 0,
                    window_cycles: 12, flow: layout.flow, text: "The second taker misses 2 of its 12 swings in this test." };
                return { ...judgement, losses: [loss], loss_facts: [{ hand: 4, step_tiles: layout.step_tiles, travel_ticks: 32 }],
                    provenance: { ...judgement.provenance!, loss_runs: [0] } };
            },
            trials: () => null,
        };
        const verdict = verdictWithCopies(clock, () => true, true, "Repeated groups", quiet, lossy);
        const [event] = watched(() => withLaneCheckScope("region_lift", () => noteMakerCopiesVerdict("Repeated groups", clock, verdict, quiet)));
        expect(verdict.holds).toBe(false);
        expect([event.scope, event.outcome, event.copies_failure_cause, event.null_reason]).toEqual(["region_lift", "rows", "shared_lane_loss", undefined]);
        expect(event.rows.some(row => row.status === "failed")).toBe(true);
    });

    it("gives the rows of a verdict whose trial of the copies failed, with that cause", () => {
        const failing: CopiesChecks = { sharedLanes: judged,
            trials: (_on, _at, _cycle, expected_output_items) => ({ survives: false, lanes: ["1/1"], expected_output_items, recovered_after_window_cycles: null, broken_by: "a test" }) };
        const verdict = verdictWithCopies(clock, () => true, true, "Coordinated Sources", quiet, failing);
        const [event] = watched(() => noteMakerCopiesVerdict("Coordinated Sources", clock, verdict, quiet));
        expect([verdict.holds, verdict.lane_check.losses.length]).toEqual([false, 0]);
        expect([event.outcome, event.copies_failure_cause, event.null_reason]).toEqual(["rows", "copies_trial_failed", undefined]);
        expect(event.rows.length).toBeGreaterThan(0);
    });
});
