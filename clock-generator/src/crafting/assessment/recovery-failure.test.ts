import { describe, expect, it } from "vitest";
import { itemRef } from "../../data/item-ref";
import { recoveryProofRows, type LossOutcome } from "../trial/disturbance-trial";
import { rememberLossWireWitnesses } from "../plan/core-result-stock";
import { recoveryFailuresOf } from ".";

describe("the state of a build a loss trial left short", () => {
    const trial = (plan_index: number, recovers: boolean) => ({
        plan_index, cut_at: 18, restore_at: 18, until_stopped: false, loss_ticks: 466, output_during_loss: 0, stopped_after_ticks: null,
        output_per_bin: [10], recovers, recovered_after_bins: recovers ? 1 : null, proven: true, ends_in: [recovers ? 10 : 0],
    });
    const outcome: LossOutcome = {
        loss: { kind: "supply", item: itemRef("copper-plate") }, bin_ticks: 72, window_cycles_per_bin: 1, expected_per_bin: 10,
        trials: [trial(0, true), trial(1, false)], planned_trials: 16, recovers: false, recovered_after_bins: null, stopped_after_ticks: null, ticks: 1000,
    };
    const failure = { restored_tick: 500, copy: 2, last_full_tick: null, stopped_first: "inserter:100001", end: { tick: 572, inserters: [], machines: [] } };

    it("is told with its loss and trial, and stays out of the outcome and the proof rows", () => {
        const before = JSON.stringify(outcome);
        rememberLossWireWitnesses({ trials: [{}, { failure }] }, outcome);
        const rows = recoveryProofRows(outcome, 1);
        expect(recoveryFailuresOf(rows)).toEqual([{ loss: "supply:copper-plate", plan_index: 1, copies_run: 1, cut_at: 18, loss_ticks: 466, ...failure }]);
        expect(JSON.stringify(outcome)).toBe(before);
        expect(JSON.stringify(rows)).not.toContain("stopped_first");
        expect(recoveryFailuresOf(rows.slice(0, 1))).toBeUndefined();
    });

    it("shares nothing with the answer it came in", () => {
        const raw = structuredClone(failure);
        rememberLossWireWitnesses({ trials: [{}, { failure: raw }] }, outcome);
        const [kept] = recoveryFailuresOf(recoveryProofRows(outcome))!;
        kept.end.tick = 0;
        expect(raw).toEqual(failure);
        raw.end.tick = 1;
        expect(recoveryFailuresOf(recoveryProofRows(outcome))![0].end).toEqual(failure.end);
    });
});
