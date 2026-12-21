import { describe, expect, it } from "vitest";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { OpenRange } from "../data-types";
import { quiet } from "./generate-blueprint-test-helpers";
import { AS_BUILT_START_PHASES, FULL_CHECK_START_PHASES } from "./trial-core";
import { FREE_RUNNING_CHECK_TICKS } from "./trial-long-run";
import { runAsBuiltCheck } from "./trial-as-built";
import { confirmationCutApplies, confirmationCutOf, madeUnderConfirmationCut, withConfirmationCut, type ConfirmationCutContext,
    type ConfirmationCutEvent } from "./confirmation-cut";
import { outputSwingRanking, type OutputSwingPass } from "./output-swing-pass";
import { stableClockOnOffer, type ClockRanking } from "./search";

// Two clocks of the processing unit sample (24 ticks; inserter: windows "start-end"), whose takers of one product compete, so a
// check runs the other taker orders. On 24 ticks the hundred and twelve phases are every tick, the dozen every other one.
// A clock composed by the per-branch clock (as-built-check-split.test.ts) that holds its long run and fails at a start phase
const COMPOSED: Record<string, string> = { "16": "0-0", "17": "0-0", "23": "0-0", "24": "0-0", "5": "5-5 13-13 21-21", "6": "6-6 14-14 22-22", "13": "5-5 13-13 21-21", "14": "5-5 13-13 21-21", "15": "5-5 13-13 21-21", "18": "6-6 14-14 22-22", "19": "6-6 14-14 22-22", "20": "6-6 14-14 22-22", "2": "20-23 0-5", "3": "4-4 12-12 20-20", "4": "4-4 12-12 20-20", "7": "4-4 12-12 20-20", "8": "4-4 12-12 20-20", "9": "20-23 0-5", "1": "21-23 0-13", "11": "21-23 0-6", "12": "21-23 0-6", "10": "21-23 0-13", "21": "21-23 0-6", "22": "21-23 0-6" };
// The sample's selected clock on master b5dc17f3 (its blast job file), stable
const SELECTED: Record<string, string> = { "23": "0-0", "24": "0-0", "12": "5-14", "16": "0-0", "17": "0-0", "21": "5-14", "5": "4-4 12-12 20-20", "6": "4-4 12-12 20-20", "2": "20-23 0-5", "9": "20-23 0-5", "11": "21-23 0-6", "13": "5-5 13-13 21-21", "14": "5-5 13-13 21-21", "15": "5-5 13-13 21-21", "18": "5-5 13-13 21-21", "19": "5-5 13-13 21-21", "20": "5-5 13-13 21-21", "22": "21-23 0-6", "1": "21-23 0-13", "10": "21-23 0-13" };
type Windows = Map<string, OpenRange[]>;
const windowsOf = (clock: Record<string, string>): Windows => new Map(Object.entries(clock).map(([id, ranges]) => [`inserter:${id}`,
    ranges.split(" ").map(range => { const [start, end] = range.split("-").map(Number); return OpenRange.from(start, end); })]));
async function processingUnit() {
    const loaded = await loadConfigFromFile(config_paths.PROCESSING_UNIT_80_CIRCUIT_EXPORT);
    return { ...loaded, overrides: { ...loaded.overrides, derive_clock_windows: false, terminal_swing_count: 1, lcm: 1 } };
}
type Configuration = Awaited<ReturnType<typeof processingUnit>>;

/** The clock's wake-ups a minute from its long run */
function wakeUpsOf(config: Configuration, windows: Windows): number {
    const run = runAsBuiltCheck(config, windows, 24, quiet, AS_BUILT_START_PHASES, undefined, FREE_RUNNING_CHECK_TICKS, undefined, false, "loop-windows", {}, "long-run");
    return run.check.wake_ups!.wake_ups_per_minute;
}

/** A search's confirmation as `confirm` makes it, after the quick trial: the hundred and twelve phases with the long run, or the phases given */
function confirmation(config: Configuration, windows: Windows, start_phases = FULL_CHECK_START_PHASES) {
    const quick = runAsBuiltCheck(config, windows, 24, quiet, AS_BUILT_START_PHASES, undefined, 0);
    return runAsBuiltCheck(config, windows, 24, quiet, start_phases, undefined, undefined, { run: quick, long_run_ticks: 0 });
}

const context = (wake_ups_per_minute: number, cuts: ConfirmationCutEvent[]): ConfirmationCutContext =>
    ({ maker: "derived", incumbent: { id: "takt_batches", label: "Batched Swings", wake_ups_per_minute }, onCut: cut => cuts.push(cut) });

describe("the confirmation cut", () => {
    it.each([["stable", SELECTED], ["failing at a start phase", COMPOSED]])("confirms a clock (%s) that costs more than the stable clock made before it as the strict dozen does",
        async (_, clock) => {
            const config = await processingUnit();
            const windows = windowsOf(clock);
            const full = confirmation(config, windows);
            const dozen = confirmation(config, windows, AS_BUILT_START_PHASES);
            const wake_ups = wakeUpsOf(config, windows);
            const cuts: ConfirmationCutEvent[] = [];
            const cut = withConfirmationCut(context(wake_ups - 1, cuts), () => confirmation(config, windows));
            const { confirmation_cut, ...rest } = cut.check;
            expect(rest).toEqual(dozen.check);
            expect(cut.check.start_phases_checked).toBeLessThanOrEqual(AS_BUILT_START_PHASES);
            expect(full.check.start_phases_checked).toBeGreaterThan(cut.check.start_phases_checked);
            expect(confirmation_cut).toEqual({ phases_not_run: FULL_CHECK_START_PHASES, incumbent_id: "takt_batches", incumbent_label: "Batched Swings",
                incumbent_wake_ups_per_minute: wake_ups - 1, wake_ups_per_minute: wake_ups });
            expect(cuts).toEqual([{ ...confirmation_cut, maker: "derived", check: "confirm", window_cycle_ticks: 24 }]);
            // the long run and the other taker orders ran as without the cut, before the start phases
            expect(cut.check.wake_ups!.wake_ups_per_minute).toBe(wake_ups);
            expect(cut.check.taker_orders_checked).toBe(full.check.taker_orders_checked);
            expect(cut.check.taker_orders_checked).toBeGreaterThan(1);
        }, 120_000);

    it("keeps the planned windows' dozen that held, with their long run, in place of their hundred and twelve phases", async () => {
        const config = await processingUnit();
        const windows = windowsOf(SELECTED);
        const dozen = runAsBuiltCheck(config, windows, 24, quiet, AS_BUILT_START_PHASES, undefined, FREE_RUNNING_CHECK_TICKS, undefined, true);
        const recheck = () => runAsBuiltCheck(config, windows, 24, quiet, FULL_CHECK_START_PHASES, undefined, FREE_RUNNING_CHECK_TICKS,
            { run: dozen, long_run_ticks: FREE_RUNNING_CHECK_TICKS }, true);
        expect(dozen.check).toMatchObject({ holds: true, start_phases_checked: AS_BUILT_START_PHASES });
        expect(recheck().check.start_phases_checked).toBeGreaterThan(AS_BUILT_START_PHASES);
        const cuts: ConfirmationCutEvent[] = [];
        const cut = withConfirmationCut(context(0, cuts), recheck);
        const { confirmation_cut, ...rest } = cut.check;
        expect(rest).toEqual(dozen.check);
        expect(confirmation_cut).toMatchObject({ phases_not_run: FULL_CHECK_START_PHASES, incumbent_id: "takt_batches", incumbent_wake_ups_per_minute: 0 });
        expect(cut.check.start_phases_checked).toBe(AS_BUILT_START_PHASES);
        expect(cuts.map(it => it.check)).toEqual(["planned"]);
    }, 120_000);

    it("checks every phase on a tie, below the stable clock, and with no cut open", async () => {
        const config = await processingUnit();
        const windows = windowsOf(SELECTED);
        const full = confirmation(config, windows);
        const wake_ups = wakeUpsOf(config, windows);
        const cuts: ConfirmationCutEvent[] = [];
        for (const incumbent of [wake_ups, wake_ups + 1, wake_ups + 0.0004]) {
            const run = withConfirmationCut(context(incumbent, cuts), () => confirmation(config, windows));
            expect(run.check).toEqual(full.check);
        }
        expect(withConfirmationCut(undefined, () => confirmation(config, windows)).check).toEqual(full.check);
        expect(cuts).toEqual([]);
    }, 120_000);

    // a maker that lists its clock from its own check of the dozen, handed its confirmation, as checkedClock does for the
    // shifted swings (phase-shifted-batch.ts): the clock it lists rests on the cut confirmation
    it("carries the cut onto a check of the dozen handed a cut confirmation, and onto none handed a full one", async () => {
        const config = await processingUnit();
        const windows = windowsOf(SELECTED);
        const wake_ups = wakeUpsOf(config, windows);
        const listed = (confirmed: ReturnType<typeof confirmation>) => runAsBuiltCheck(config, windows, 24, quiet, AS_BUILT_START_PHASES, undefined,
            FREE_RUNNING_CHECK_TICKS, { run: confirmed, long_run_ticks: FREE_RUNNING_CHECK_TICKS });
        const cut = withConfirmationCut(context(wake_ups - 1, []), () => confirmation(config, windows));
        expect(cut.check.confirmation_cut).toBeDefined();
        const from_cut = listed(cut);
        expect(from_cut.check.confirmation_cut).toEqual(cut.check.confirmation_cut);
        const { confirmation_cut, ...rest } = from_cut.check;
        expect(rest).toEqual(listed(confirmation(config, windows)).check);
        expect(listed(confirmation(config, windows)).check.confirmation_cut).toBeUndefined();
    }, 120_000);
});

describe("a maker run under the cut", () => {
    type Run = { alternatives: { id: string; verdict: string }[]; also?: Run[] };
    const incumbent = { id: "takt_batches", label: "Batched Swings", wake_ups_per_minute: 100 };
    /** A maker whose search cuts one check where a cut is open, and lists one clock of the verdict given */
    const maker = (verdict: (cut: boolean) => string) => {
        const calls: { cut: boolean; kept: boolean }[] = [];
        const make = () => {
            const call = { cut: confirmationCutOf(200, FULL_CHECK_START_PHASES, 24, "confirm") !== undefined, kept: false };
            calls.push(call);
            return { run: { alternatives: [{ id: "time_study_windows", verdict: verdict(call.cut) }] } as Run, keep: () => { call.kept = true; } };
        };
        return { calls, make };
    };

    it("runs again without the cut, and keeps only that run, where a check was cut and the run lists a clock that is not stable", () => {
        for (const not_stable of ["no recovery", "unstable"]) {
            const { calls, make } = maker(cut => cut ? not_stable : "stable");
            const events: ConfirmationCutEvent[] = [];
            const run = madeUnderConfirmationCut({ maker: "derived", incumbent, onCut: event => events.push(event) }, make);
            expect(calls).toEqual([{ cut: true, kept: false }, { cut: false, kept: true }]);
            expect(run.alternatives[0].verdict).toBe("stable");
            expect(events).toEqual([expect.objectContaining({ maker: "derived", check: "confirm", wake_ups_per_minute: 200, redone: true })]);
        }
    });

    it("also runs again where the run lists nothing, or a copy made with shared windows that is not stable", () => {
        const none = { calls: [] as boolean[], make: () => {
            const cut = confirmationCutOf(200, FULL_CHECK_START_PHASES, 24, "confirm") !== undefined;
            none.calls.push(cut);
            return { run: cut ? null : { alternatives: [] }, keep: () => {} };
        } };
        madeUnderConfirmationCut({ maker: "derived", incumbent }, none.make);
        expect(none.calls).toEqual([true, false]);
        const shared = { calls: [] as boolean[], make: () => {
            const cut = confirmationCutOf(200, FULL_CHECK_START_PHASES, 24, "confirm") !== undefined;
            shared.calls.push(cut);
            return { run: { alternatives: [{ id: "a", verdict: "stable" }], also: [{ alternatives: [{ id: "a_shared", verdict: cut ? "unstable" : "stable" }] }] }, keep: () => {} };
        } };
        madeUnderConfirmationCut({ maker: "derived", incumbent }, shared.make);
        expect(shared.calls).toEqual([true, false]);
    });

    it("keeps the run made with the cut where every clock it lists is stable, or where no check was cut", () => {
        const stable = maker(() => "stable");
        const events: ConfirmationCutEvent[] = [];
        madeUnderConfirmationCut({ maker: "derived", incumbent, onCut: event => events.push(event) }, stable.make);
        expect(stable.calls).toEqual([{ cut: true, kept: true }]);
        expect(events.map(it => it.redone)).toEqual([undefined]);
        const uncut = maker(() => "no recovery");
        madeUnderConfirmationCut({ maker: "derived", incumbent: { ...incumbent, wake_ups_per_minute: 300 } }, uncut.make);
        expect(uncut.calls).toEqual([{ cut: false, kept: true }]);
        const closed = maker(() => "no recovery");
        madeUnderConfirmationCut(undefined, closed.make);
        expect(closed.calls).toEqual([{ cut: false, kept: true }]);
    });

    // a site task that makes a clock another run assessed lists nothing (merged away), where Node lists the clock and judges it
    describe("a run merged away as a clock assessed before it", () => {
        /** A maker whose cut run makes the clock of signature "s" again, merged away with its own check holding or not */
        const merged = (holds: boolean) => {
            const calls: boolean[] = [];
            const make = () => {
                const cut = confirmationCutOf(200, FULL_CHECK_START_PHASES, 24, "confirm") !== undefined;
                calls.push(cut);
                return { run: { signature: "s", alternatives: [] as { verdict: string }[], merged_away: { holds } }, keep: () => {} };
            };
            return { calls, make };
        };

        it("is kept where that clock's run lists only stable clocks and its own check holds", () => {
            const kept = merged(true);
            madeUnderConfirmationCut({ maker: "derived", incumbent }, kept.make, new Set(["s"]));
            expect(kept.calls).toEqual([true]);
        });

        it("runs again where that clock's run lists a clock that is not stable, or its own check fails", () => {
            const not_stable = merged(true);
            madeUnderConfirmationCut({ maker: "derived", incumbent }, not_stable.make, new Set(["other"]));
            expect(not_stable.calls).toEqual([true, false]);
            const fails = merged(false);
            madeUnderConfirmationCut({ maker: "derived", incumbent }, fails.make, new Set(["s"]));
            expect(fails.calls).toEqual([true, false]);
            // with no stable signatures given, it runs again as a run that lists nothing
            const none = merged(true);
            madeUnderConfirmationCut({ maker: "derived", incumbent }, none.make);
            expect(none.calls).toEqual([true, false]);
        });
    });
});

describe("the stable clock a cut compares with", () => {
    const ranking = (it: Partial<ClockRanking>): ClockRanking => ({ meets_target_rate: true, recovery_untried: false, rate_off_target: 0, holds_expected_output: true,
        wake_ups_per_minute: 600, recovery_window_cycles: 1, window_count: 4, ...it });
    const runs = (...rankings: ClockRanking[]) => rankings.map((r, index) => ({ signature: `${index}`, alternatives: [{ id: `clock_${index}`, label: `Clock ${index}`, ranking: r }] }));

    it("is the clock the selection ends on, where it can be selected as stable", () => {
        expect(stableClockOnOffer(runs(ranking({ wake_ups_per_minute: 900 }), ranking({})), it => it.ranking))
            .toEqual({ id: "clock_1", label: "Clock 1", wake_ups_per_minute: 600 });
    });

    it("counts zero wake-ups and skips an uncounted clock when choosing the incumbent", () => {
        expect(stableClockOnOffer(runs(ranking({ wake_ups_per_minute: 0 })), it => it.ranking))
            .toEqual({ id: "clock_0", label: "Clock 0", wake_ups_per_minute: 0 });
        expect(stableClockOnOffer(runs(ranking({ wake_ups_per_minute: null }), ranking({ wake_ups_per_minute: 2.5 })), it => it.ranking))
            .toEqual({ id: "clock_1", label: "Clock 1", wake_ups_per_minute: 2.5 });
    });

    it("admits a clock only once its judged output wait is reached", () => {
        const pass = {
            limit: { through_count: 4, wait: 6, swing_ticks: 24, placement: { belt: 1, tiles: 1, sender: "s", receiver: "r", copy: 1, upstream_copy: 1 } },
            wait: 6,
        } satisfies OutputSwingPass;
        const clock = { id: "swings-8", label: "swings-8", verdict: "stable", judged_output_wait: 12, ranking: ranking({ wake_ups_per_minute: 1 }) };
        const offered = [{ signature: clock.id, alternatives: [clock] }];
        expect(stableClockOnOffer(offered, it => outputSwingRanking(it, pass))).toBeUndefined();
        expect(stableClockOnOffer(offered, it => outputSwingRanking(it, { ...pass, wait: 12 })))
            .toEqual({ id: clock.id, label: clock.label, wake_ups_per_minute: 1 });
    });

    it("is none where the selection ends on a clock not at the first tier, or one without wake-ups", () => {
        expect(stableClockOnOffer(runs(ranking({ meets_target_rate: false, holds_expected_output: false })), it => it.ranking)).toBeUndefined();
        expect(stableClockOnOffer(runs(ranking({ meets_target_rate: false, rate_off_target: -1 })), it => it.ranking)).toBeUndefined();
        expect(stableClockOnOffer(runs(ranking({ recovery_untried: true })), it => it.ranking)).toBeUndefined();
        expect(stableClockOnOffer(runs(ranking({ runs_fast: 0.0002 })), it => it.ranking)).toBeUndefined();
        expect(stableClockOnOffer(runs(ranking({ wake_ups_per_minute: null })), it => it.ranking)).toBeUndefined();
        expect(stableClockOnOffer([null], (it: { id: string; label: string; ranking: ClockRanking }) => it.ranking)).toBeUndefined();
    });
});

describe("a generation that may cut", () => {
    it("is one not switched off, outside a region group, on a build ranked by its long-run figure", async () => {
        const plain = await loadConfigFromFile(config_paths.ELECTRIC_FURNACE_20);
        // on by default
        expect(confirmationCutApplies(plain, undefined, false)).toBe(true);
        // the off switch
        expect(confirmationCutApplies(plain, false, false)).toBe(false);
        // a region group's own generation
        expect(confirmationCutApplies(plain, undefined, true)).toBe(false);
        // a loop of machines, and a machine that makes its own ingredient: ranked by the mean over starts
        expect(confirmationCutApplies(await loadConfigFromFile(config_paths.AGRICULTURAL_SCIENCE_250), undefined, false)).toBe(false);
        expect(confirmationCutApplies(await loadConfigFromFile(config_paths.IRON_BACTERIA_380_CULTIVATION), undefined, false)).toBe(false);
    });
});
