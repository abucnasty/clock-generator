import { beforeAll, describe, expect, it } from "vitest";
import { itemRef } from "../../data/item-ref";
import { withoutOutsideSupply } from "../../config/outside-supply";
import {
    disturbanceTrialsOf, LATE_AFTER_WINDOW_CYCLES, lossId, lossLabel, lossLimitOf, LossOutcome, LossTrial, MAX_RECOVERY_WINDOW_CYCLES,
    reportOf, recoveryBinsOf, trialCountOf, verdictOf, withEveryTrialCounted,
} from "./disturbance-trial";
import { SPOIL_LIMIT_SHARE } from "../../common/rule-constants";
import { notTriedSentence } from "../explain/why-not-stable";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { loadConfigFromFile } from "../../config/loader";
import { config_paths } from "../../config/config-paths";
import type { Config } from "../../config/schema";

describe("a trial that is short late in its window", () => {
    it("gives a bin of many window cycles three bins and holds it to the last two: the first after the release holds what the loss held back", () => {
        // whole-tick window cycles: the window cycles as they are
        expect(recoveryBinsOf(1)).toEqual({ recovery_bins: 40, hold_bins: 8 });
        expect(recoveryBinsOf(1, 4, 2)).toEqual({ recovery_bins: 4, hold_bins: 2 });
        // 4 window cycles a bin: 10 bins, held to 2, as the window cycles give it
        expect(recoveryBinsOf(4)).toEqual({ recovery_bins: 10, hold_bins: 2 });
        // a subtick clock of 16000/161 ticks: 161 window cycles a bin, so 1 bin of each before
        expect(recoveryBinsOf(161)).toEqual({ recovery_bins: 3, hold_bins: 2 });
    });
});

describe("the losses a build whose items spoil is tried with", () => {
    it("are shorter than three quarters of the spoil time of the item of the build that spoils first", async () => {
        expect(SPOIL_LIMIT_SHARE).toBe(0.75);
        const registryOf = async (file: string) => createEntityRegistryFromConfig(await loadConfigFromFile(file));
        // iron bacteria spoil in a minute, the nutrients burned in five
        expect(lossLimitOf(await registryOf(config_paths.IRON_BACTERIA_380_CULTIVATION))).toEqual({ ticks: 2700, item: { name: "iron-bacteria", quality: "normal" } });
        // nutrients in five minutes, pentapod eggs in fifteen, the packs in an hour, bioflux in two
        expect(lossLimitOf(await registryOf(config_paths.AGRICULTURAL_SCIENCE_250))).toEqual({ ticks: 13500, item: { name: "nutrients", quality: "normal" } });
        expect(lossLimitOf(await registryOf(config_paths.AUTOMATION_SCIENCE_240))).toBeNull();
    });

    it("are named in the verdict, which no other build's has", () => {
        const none: LossOutcome = { loss: { kind: "none" }, bin_ticks: 100, window_cycles_per_bin: 1, expected_per_bin: 10, trials: [], planned_trials: 1, recovers: true,
            recovered_after_bins: 0, stopped_after_ticks: 0, ticks: 1000 };
        expect(verdictOf(reportOf(100, 10, none, [], { ticks: 2700, item: { name: "iron-bacteria", quality: "normal" } })).loss_limit).toEqual({ ticks: 2700, item: { name: "iron-bacteria", quality: "normal" } });
        expect(verdictOf(reportOf(100, 10, none, [])).loss_limit).toBeUndefined();
    });
});

// Automation science: copper plates and gear wheels off one belt into a machine, the packs onto another
describe("the verdict of a clock's losses", () => {
    const outcome = (loss: LossOutcome["loss"], recovers: boolean): LossOutcome => ({
        loss, bin_ticks: 100, window_cycles_per_bin: 1, expected_per_bin: 10, trials: [], planned_trials: 16, recovers,
        recovered_after_bins: recovers ? 1 : null, stopped_after_ticks: 50, ticks: 1000,
    });

    it("names the losses it does not get back from", () => {
        const report = reportOf(100, 10, outcome({ kind: "none" }, true), [
            outcome({ kind: "supply", item: { name: "coal", quality: "normal" } }, false),
            outcome({ kind: "supply", item: { name: "iron-plate", quality: "normal" } }, true),
            outcome({ kind: "supply", item: { name: "copper-plate", quality: "normal" } }, false),
            outcome({ kind: "output", item: { name: "iron-gear-wheel", quality: "normal" } }, true),
        ]);
        expect(verdictOf(report)).toEqual({
            survives: false,
            broken_by: ["coal stops arriving", "copper plate stops arriving"],
            recovered_after_window_cycles: null,
            recovered_after_ticks: null,
        });
    });

    it("names the losses that were not tried after the first it does not get back from, and has none for a clock that tried them all", () => {
        const report = reportOf(100, 10, outcome({ kind: "none" }, true), [outcome({ kind: "supply", item: { name: "coal", quality: "normal" } }, false)], null, [
            { kind: "supply", item: { name: "iron-plate", quality: "normal" } }, { kind: "output", item: { name: "iron-gear-wheel", quality: "normal" } },
        ]);
        expect(verdictOf(report)).toEqual({
            survives: false,
            broken_by: ["coal stops arriving"],
            not_tried: ["iron plate stops arriving", "iron gear wheel is not taken away"],
            recovered_after_window_cycles: null,
            recovered_after_ticks: null,
        });
        expect(verdictOf(reportOf(100, 10, outcome({ kind: "none" }, true), [outcome({ kind: "supply", item: { name: "coal", quality: "normal" } }, true)]))).not.toHaveProperty("not_tried");
    });

    it("says in a sentence what was not tried, and nothing where all was", () => {
        expect(notTriedSentence(["iron plate stops arriving", "iron gear wheel is not taken away"]))
            .toBe(" Not tried, since one failure is enough: iron plate stops arriving, iron gear wheel is not taken away.");
        expect(notTriedSentence([])).toBe("");
        expect(notTriedSentence(undefined)).toBe("");
    });

    it("names none for a clock that gets back from every loss", () => {
        const report = reportOf(100, 10, outcome({ kind: "none" }, true), [outcome({ kind: "supply", item: { name: "coal", quality: "normal" } }, true)]);
        expect(verdictOf(report)).toEqual({ survives: true, broken_by: [], recovered_after_window_cycles: 1, recovered_after_ticks: 100 });
    });

    it("uses the longest elapsed recovery across the losses, including part of a bin", () => {
        const report = reportOf(37.5, 10, outcome({ kind: "none" }, true), [
            { ...outcome({ kind: "supply", item: { name: "coal", quality: "normal" } }, true), bin_ticks: 75, window_cycles_per_bin: 2, recovered_after_bins: 1 + 8 / 75 },
            { ...outcome({ kind: "output", item: { name: "iron-gear-wheel", quality: "normal" } }, true), bin_ticks: 75, window_cycles_per_bin: 2, recovered_after_bins: 0.5 },
        ]);
        expect(verdictOf(report).recovered_after_ticks).toBe(83);
    });
});

describe("the trials of a loss that breaks a clock, as numbers", () => {
    const trial = (cut_at: number, loss_ticks: number, until_stopped: boolean, recovers: boolean, plan_index = 0): LossTrial => ({
        plan_index, cut_at, restore_at: cut_at, until_stopped, loss_ticks, output_during_loss: 0, stopped_after_ticks: until_stopped ? loss_ticks : null,
        output_per_bin: [10], recovers, recovered_after_bins: recovers ? 1 : null, proven: true, ends_in: [10],
    });
    const outcome = (loss: LossOutcome["loss"], trials: LossTrial[], planned_trials = 16): LossOutcome => ({
        loss, bin_ticks: 72, window_cycles_per_bin: 1, expected_per_bin: 10, trials, planned_trials, recovers: trials.every(it => it.recovers),
        recovered_after_bins: null, stopped_after_ticks: null, ticks: 1000,
    });
    const stopped = [0, 18, 36, 54].map(cut => trial(cut, 1900, true, true));

    it("give the trials planned, every one run, those recovered from, and the first not recovered from: the sixth of 16, a quarter of the time to stop", () => {
        const copper = { ...outcome({ kind: "supply", item: { name: "copper-plate", quality: "normal" } }, [...stopped, trial(0, 466, false, true), trial(18, 466, false, false)]),
            every_trial: { run: 16, recovered: 15 } };
        expect(trialCountOf(copper)).toEqual({ loss: { kind: "supply", items: [{ name: "copper-plate", quality: "normal" }] }, planned: 16, run: 16, recovered: 15,
            first_not_recovered: { cut_at: 18, loss_ticks: 466, until_stopped: false } });
    });

    // the first run stops at plan trial 5; run again without it, trial 10 does not recover; run without both, every other one does
    it("are run to the end of the plan: again from the same start with each trial that did not recover left out, until none fails", () => {
        const copper = { kind: "supply", item: itemRef("copper-plate") } as const;
        const planOf = (skipped: readonly number[], fails: number | null) => Array.from({ length: 16 }, (_, index) => index)
            .filter(index => !skipped.includes(index))
            .map(index => trial(index * 9, index < 4 ? 1900 : 466, index < 4, index !== fails, index))
            .filter((_, at, all) => fails === null || all[at].plan_index <= fails);
        const first = outcome(copper, planOf([], 5));
        const asked: number[][] = [];
        const rerun = (skipped: readonly { plan_index: number; stopped_after_ticks: number | null }[]) => {
            asked.push(skipped.map(it => it.plan_index));
            return outcome(copper, planOf(skipped.map(it => it.plan_index), skipped.length === 1 ? 10 : null));
        };
        const counted = withEveryTrialCounted(first, rerun);
        expect(asked).toEqual([[5], [5, 10]]);
        expect(counted.every_trial).toEqual({ run: 16, recovered: 14 });
        // the outcome is the first run's: its trials end at the first that does not recover, which the verdict names
        expect(counted.trials).toBe(first.trials);
        expect(counted.ticks).toBe(3000);
        expect(trialCountOf(counted)).toEqual({ loss: { kind: "supply", items: [{ name: "copper-plate", quality: "normal" }] }, planned: 16, run: 16, recovered: 14,
            first_not_recovered: { cut_at: 45, loss_ticks: 466, until_stopped: false } });
    });

    it("run nothing more for a loss the clock recovers from, or the run with nothing cut", () => {
        const never = () => { throw new Error("run again"); };
        const recovered = outcome({ kind: "supply", item: { name: "copper-plate", quality: "normal" } }, stopped);
        expect(withEveryTrialCounted(recovered, never)).toBe(recovered);
        const none = outcome({ kind: "none" }, [trial(0, 0, false, true)], 1);
        expect(withEveryTrialCounted(none, never)).toBe(none);
    });

    it("stop with an error where the runs go on failing after as many runs as the plan has trials", () => {
        const failing = outcome({ kind: "supply", item: { name: "copper-plate", quality: "normal" } }, [trial(0, 1900, true, false)], 2);
        expect(() => withEveryTrialCounted(failing, () => failing)).toThrow(/2 planned/);
    });

    it("count a first trial that runs its course and does not recover, and an output blockage or an excess by its items", () => {
        expect(trialCountOf({ ...outcome({ kind: "output", item: { name: "automation-science-pack", quality: "normal" } }, [trial(0, 216, true, false)]), every_trial: { run: 16, recovered: 4 } })).toEqual({
            loss: { kind: "output", items: [{ name: "automation-science-pack", quality: "normal" }] }, planned: 16, run: 16, recovered: 4,
            first_not_recovered: { cut_at: 0, loss_ticks: 216, until_stopped: true } });
        const excess = { kind: "excess", at: [{ machine_id: "machine:1", item: itemRef("iron-ore"), count: 67 }, { machine_id: "machine:2", item: itemRef("iron-ore"), count: 3 }] } as const;
        expect(trialCountOf(outcome(excess, [trial(0, 0, false, true), trial(18, 0, false, false)], 4))?.loss).toEqual({ kind: "excess", items: [{ name: "iron-ore", quality: "normal" }] });
    });

    it("say of a first trial not recovered from that it ended over its expected output, and nothing of one that fell short or was at it", () => {
        const ended = (ends_in: number[]) => ({ ...trial(0, 216, true, false), output_per_bin: ends_in, ends_in, proven: false });
        const countOf = (ends_in: number[]) => trialCountOf(outcome({ kind: "output", item: { name: "grenade", quality: "normal" } }, [ended(ends_in)]))!.first_not_recovered;
        expect(countOf([12, 10])).toEqual({ cut_at: 0, loss_ticks: 216, until_stopped: true, over: true });
        expect(countOf([8, 10])).not.toHaveProperty("over");
        expect(countOf([12, 8])).not.toHaveProperty("over");
        // a run of the copies: each copy that is not back, on its own
        const copies = (...ends: number[][]) => ({ ...ended(ends.flat()), copies: ends.map((ends_in, at) => ({ copy: at + 1, recovers: false, ends_in })) });
        const copiesOf = (...ends: number[][]) => trialCountOf(outcome({ kind: "output", item: { name: "grenade", quality: "normal" } }, [copies(...ends)]))!.first_not_recovered;
        expect(copiesOf([11], [12])).toHaveProperty("over", true);
        expect(copiesOf([11], [9])).not.toHaveProperty("over");
    });

    it("are not given for a loss the clock recovers from", () => {
        expect(trialCountOf(outcome({ kind: "supply", item: { name: "copper-plate", quality: "normal" } }, stopped))).toBeNull();
    });

    it("are in the verdict for each loss that breaks the clock, in the order of the losses it does not recover from, and absent from a clock that recovers", () => {
        const none = outcome({ kind: "none" }, [trial(0, 0, false, true)], 1);
        const coal = { ...outcome({ kind: "supply", item: { name: "coal", quality: "normal" } }, [trial(0, 1900, true, true), trial(18, 1900, true, false)]), every_trial: { run: 16, recovered: 13 } };
        const copper = { ...outcome({ kind: "supply", item: { name: "copper-plate", quality: "normal" } }, [trial(36, 1900, true, false)]), every_trial: { run: 16, recovered: 0 } };
        const verdict = verdictOf(reportOf(72, 10, none, [coal, outcome({ kind: "supply", item: { name: "iron-plate", quality: "normal" } }, stopped), copper]));
        expect(verdict.broken_by).toEqual(["coal stops arriving", "copper plate stops arriving"]);
        expect(verdict.trial_counts?.map(it => [it.loss.items[0], it.planned, it.run, it.recovered])).toEqual([[itemRef("coal"), 16, 16, 13], [itemRef("copper-plate"), 16, 16, 0]]);
        expect(verdictOf(reportOf(72, 10, none, [outcome({ kind: "supply", item: { name: "iron-plate", quality: "normal" } }, stopped)]))).not.toHaveProperty("trial_counts");
    });
});

describe("the losses a build can have", () => {
    let config: Config;

    beforeAll(async () => {
        // the build the generation clocks: without the sample's feeders (outside supply)
        config = withoutOutsideSupply(await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240));
    });

    it("are one for each item that comes off a belt and one for each that leaves on one, the product of the build among them", () => {
        const losses = disturbanceTrialsOf(createEntityRegistryFromConfig(structuredClone(config)), { name: "automation-science-pack", quality: "normal" });
        expect(losses.map(lossId).sort()).toEqual(["output:automation-science-pack", "supply:copper-plate", "supply:iron-gear-wheel"]);
        expect(losses.map(lossLabel)).toContain("copper plate stops arriving");
        expect(losses.map(lossLabel)).toContain("automation science pack is not taken away");
    });

    it("are worded with the game's name of the item, not its id", () => {
        expect(lossLabel({ kind: "supply", item: { name: "tungsten-ore", quality: "normal" } })).toBe("tungsten ore stops arriving");
        expect(lossLabel({ kind: "output", item: { name: "military-science-pack", quality: "normal" } })).toBe("military science pack is not taken away");
        expect(lossLabel({ kind: "none" })).toBe("nothing is cut");
        expect(lossId({ kind: "output", item: { name: "military-science-pack", quality: "normal" } })).toBe("output:military-science-pack");
        const excess = { kind: "excess", at: [{ machine_id: "machine:1", item: itemRef("iron-ore"), count: 67 }] } as const;
        expect(lossLabel(excess)).toBe("iron ore comes over its mean");
        expect(lossId(excess)).toBe("excess:iron-ore");
        const two = { kind: "excess", at: [{ machine_id: "machine:1", item: itemRef("iron-ore"), count: 3 }, { machine_id: "machine:1", item: itemRef("stone"), count: 2 }] } as const;
        expect(lossLabel(two)).toBe("iron ore and stone come over their mean");
    });
});

describe("what the generator calls stable", () => {
    it("gives the build 40 periods to be back after a loss", () => {
        expect(MAX_RECOVERY_WINDOW_CYCLES).toBe(40);
    });

    it("calls a trial short late when it falls short only after period 32 of its 40", () => {
        expect(LATE_AFTER_WINDOW_CYCLES).toBe(32);
    });
});
