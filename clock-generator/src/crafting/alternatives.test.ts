import { describe, expect, it } from "vitest";
import { exactWitnessRecovery } from "./alternatives";
import type { LossOutcome, LossTrial } from "./disturbance-trial";

function recovery(period: number, bins: number, proven = false): LossOutcome {
    const loss = { kind: "supply", item: "iron-plate" } as const;
    const output = Array<number>(bins).fill(20);
    const trial: LossTrial = {
        plan_index: 0, cut_at: 0, restore_at: 0, until_stopped: true, loss_ticks: period, output_during_loss: 0,
        stopped_after_ticks: 48, output_per_bin: output, recovers: true, recovered_after_bins: 0, proven, ends_in: output,
    };
    return {
        loss, bin_ticks: period, window_cycles_per_bin: 1, expected_per_bin: 20, trials: [trial], planned_trials: 1,
        recovers: true, recovered_after_bins: 0, stopped_after_ticks: 48, ticks: (bins + 1) * period,
    };
}

describe("exact witness recovery", () => {
    it.each([
        [10648, 3, true],
        [10648, 2, false],
        [1200, 7, false],
        [1200, 8, true],
    ])("checks a %i-tick period with %i unproven exact bins", (period, bins, passes) => {
        expect(exactWitnessRecovery(recovery(period, bins), period)).toBe(passes);
    });

    it("holds a trial not back in the first horizon to the full 8 bins it was judged in", () => {
        const outcome = recovery(11616, 40);
        const trial = outcome.trials[0]!;
        trial.ends_in = [20, 20, 20, 19, 21, 20, 20, 20];
        expect(exactWitnessRecovery(outcome, 11616)).toBe(false);
        trial.ends_in = Array<number>(8).fill(20);
        expect(exactWitnessRecovery(outcome, 11616)).toBe(true);
        expect(exactWitnessRecovery(recovery(11616, 8), 11616)).toBe(true);
    });

    it("accepts proven copy cycles and checks every bin of each copy", () => {
        const outcome = recovery(10648, 2, true);
        const trial = outcome.trials[0]!;
        trial.copies = [1, 2].map(copy => ({ copy, recovers: true, ends_in: [20, 20] }));
        expect(exactWitnessRecovery(outcome, 10648)).toBe(true);
        trial.copies[1]!.ends_in = [19, 21];
        expect(exactWitnessRecovery(outcome, 10648)).toBe(false);
    });

    it("requires observed clock-aligned bins for each unproven copy", () => {
        const outcome = recovery(10648, 3);
        const trial = outcome.trials[0]!;
        trial.copies = [1, 2].map(copy => ({ copy, recovers: true, ends_in: [20, 20, 20] }));
        expect(exactWitnessRecovery(outcome, 10648)).toBe(false);
        for (const copy of trial.copies) copy.ends_in_on_the_clock = [20, 20, 20];
        expect(exactWitnessRecovery(outcome, 10648)).toBe(true);
    });
});
