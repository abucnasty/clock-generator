import { describe, expect, it } from "vitest";
import { automationRow } from "../../test-data/automation-row";
import { quiet } from "../generate-blueprint-test-helpers";
import { copiesDisturbanceTrial, copiesTrialKey, describeCopiesShort } from "./shared-lane-trial";
import { canonicalKey } from "../plan/canonical-key";
import { deciderBuildOrderOf } from "../trial/trial-core";
import { OpenRange } from "../../data-types";
import type { SkippedTrial } from "../trial/disturbance-trial";
import { lossOutcomeOnSharedLanes } from "./shared-lane-model";
import { sharedLaneRunsOf } from "./shared-lane-layout";

// nine automation science machines of one copy, 9 tiles apart on one belt; the clock of 72 ticks that the generator calls
// pitch_pickups for this build (its windows as it gives them, one output swing a window cycle): on the lanes the nine
// input inserters take from, it recovers from the first five copper plate stops and not from the sixth; of all 16, from 14
describe("the trials on the lanes a build's inserters share of a clock that one trial breaks", () => {
    const config = automationRow({ machines: 9, pitch: 9 });
    const inputs = Array.from({ length: 9 }, (_, index) => [`inserter:${2 * index + 1}`, [{ start: 1, end: 24 }]] as const);
    const outputs = Array.from({ length: 9 }, (_, index) => [`inserter:${2 * index + 2}`, [{ start: 0, end: 3 }, { start: 36, end: 39 }]] as const);
    const windows = Object.fromEntries([...inputs, ...outputs]);
    const with_swings = { ...config, overrides: { terminal_swing_count: 1 } };

    it("give the trials of the loss as numbers: every one of the 16 planned is run, 14 recover; the first not recovered from is the sixth, cut at tick 18 for 466 ticks", () => {
        const verdict = copiesDisturbanceTrial(with_swings, windows, 72, 288, quiet);
        expect(verdict?.survives).toBe(false);
        expect(verdict?.trial_counts).toEqual([{ loss: { kind: "supply", items: [{ name: "copper-plate", quality: "normal" }] }, planned: 16, run: 16, recovered: 14,
            first_not_recovered: { cut_at: 18, loss_ticks: 466, until_stopped: false } }]);
        expect(verdict?.trial).toMatchObject({ cut_at: 18, loss_ticks: 466, until_stopped: false });
    });

    it("run the trial after the one left out from the state the run was in before it: the trials before it are those of the run that stopped", () => {
        const { readings } = sharedLaneRunsOf(with_swings);
        const { under, layouts } = readings[0];
        const ranges = new Map([...inputs, ...outputs].map(([id, list]) => [id, list.map(range => OpenRange.from(range.start, range.end))] as const));
        const loss = { kind: "supply", item: { name: "copper-plate", quality: "normal" } } as const;
        const runOf = (skipped_trials?: readonly SkippedTrial[]) => lossOutcomeOnSharedLanes(under, ranges, 72, layouts[0], 1, quiet,
            { loss, window_cycle_ticks: 72, expected_output_items: 288, ...(skipped_trials !== undefined && { skipped_trials }) });
        const first = runOf();
        const failed = first.trials[first.trials.length - 1];
        expect(failed).toMatchObject({ plan_index: 5, cut_at: 18, loss_ticks: 466, recovers: false });
        const next = runOf([{ plan_index: failed.plan_index, stopped_after_ticks: failed.stopped_after_ticks }]);
        expect(next.trials.slice(0, 5)).toEqual(first.trials.slice(0, 5));
        expect(next.trials[5].plan_index).toBe(6);
    });
});

describe("the key of the trials on the copies", () => {
    const config = { ...automationRow({ machines: 9, pitch: 9 }), overrides: { terminal_swing_count: 1 } };
    const inputs = Array.from({ length: 9 }, (_, index) => [`inserter:${2 * index + 1}`, [{ start: 1, end: 24 }]] as const);
    const outputs = Array.from({ length: 9 }, (_, index) => [`inserter:${2 * index + 2}`, [{ start: 0, end: 3 }, { start: 36, end: 39 }]] as const);
    const windows = Object.fromEntries([...inputs, ...outputs]);

    it("names which trials they are, the lanes the copies share, and the order of the window deciders on each reading of the lanes", () => {
        const key = copiesTrialKey(config, windows, 72, 288)!;
        const { lanes, readings } = sharedLaneRunsOf(config);
        expect(key).toContain(canonicalKey({ trial: "copies", lanes: lanes.filter(lane => lane.shared).map(lane => `${lane.belt_id}/${lane.lane}`) })!);
        const ranges = new Map([...inputs, ...outputs].map(([id, list]) => [id, list.map(range => OpenRange.from(range.start, range.end))] as const));
        const orders = readings.map(({ under }) => deciderBuildOrderOf({ ...under, overrides: { ...under.overrides, derive_clock_windows: false } }, ranges, 72));
        // the nine input inserters share one decider, and the nine output inserters another
        expect(Object.keys(orders[0]).sort((a, b) => orders[0][a] - orders[0][b])).toEqual([...inputs, ...outputs].map(([id]) => id));
        expect(new Set(Object.values(orders[0])).size).toBe(18);
        expect(key).toContain(canonicalKey(orders)!);
    });

    it("is another key for other windows, another window cycle, another expected output or another config", () => {
        const key = copiesTrialKey(config, windows, 72, 288);
        const others = [
            copiesTrialKey(config, { ...windows, "inserter:1": [{ start: 2, end: 25 }] }, 72, 288),
            copiesTrialKey(config, windows, 144, 288),
            copiesTrialKey(config, windows, 72, 289),
            copiesTrialKey({ ...config, overrides: { terminal_swing_count: 2 } }, windows, 72, 288),
        ];
        expect(new Set([key, ...others]).size).toBe(others.length + 1);
        expect(copiesTrialKey(config, windows, 72, 288)).toBe(key);
    });
});

describe("the sentence of a trial on the copies after which a copy is not back", () => {
    const short = [{ copy: 4, items_per_window_cycle: [96, 80] }];

    it("says that the infinite end of the output belt is shut, where the config states its output belt", () => {
        expect(describeCopiesShort({ kind: "output", item: { name: "automation-science-pack", quality: "normal" } }, ["1/1"], 9, short, 96, true))
            .toBe("Automation science pack is not taken away at the infinite end of the output belt: the infinite end is shut, and every lane upstream "
                + "backs up from there. Then the infinite end opens again. Copy 4 from the entry ends at 96 and 80 a period, where one copy makes 96.");
    });

    it("says that the copies do not have it taken away, where the config states no output belt", () => {
        expect(describeCopiesShort({ kind: "output", item: { name: "automation-science-pack", quality: "normal" } }, ["1/1"], 9, short, 96))
            .toBe("Automation science pack is not taken away from the 9 copies, and is taken away again. "
                + "Copy 4 from the entry ends at 96 and 80 a period, where one copy makes 96.");
    });

    it("names a partial copy's share as the output it is short of, not one copy's", () => {
        const copper = { kind: "supply", item: { name: "copper-plate", quality: "normal" } } as const;
        const part = { copy: 2, judged_at: { outputs: ["inserter:2", "inserter:4"], expected_per_bin: 64, shares: [] } };
        expect(describeCopiesShort(copper, ["1/2"], 1.5, [{ copy: 2, items_per_window_cycle: [64, 48] }], 96, false, undefined, [part]))
            .toBe("Copper plate stops arriving at the entry of lane 2 of belt 1, which the 1.5 copies share, and comes back. "
                + "Copy 2 from the entry, the partial copy, ends at 64 and 48 a period, where its share makes 64. One copy makes 96.");
        expect(describeCopiesShort(copper, ["1/2"], 2.5, [{ copy: 1, items_per_window_cycle: [96, 80] }, { copy: 3, items_per_window_cycle: [64, 48] }], 96,
            false, undefined, [{ ...part, copy: 3 }]))
            .toBe("Copper plate stops arriving at the entry of lane 2 of belt 1, which the 2.5 copies share, and comes back. "
                + "Copy 1 from the entry ends at 96 and 80 a period. "
                + "Copy 3 from the entry, the partial copy, ends at 64 and 48 a period, where its share makes 64. One copy makes 96.");
    });
});
