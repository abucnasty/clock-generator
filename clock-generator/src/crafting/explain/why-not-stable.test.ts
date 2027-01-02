import { describe, expect, it } from "vitest";
import { ChestType } from "../../common/entity-types";
import type { ExportShortfall } from "../trial/export-delivery";
import type { FullOutputChest } from "../trial/full-output-chests";
import type { ClockRanking } from "../search";
import { NotMadeClock, whyNotStable, WhyNotStableBuild, WhyNotStableClock, whyNotStableClockOf } from "./why-not-stable";

/** A clock at the target that holds and recovers, changed by `overrides` */
function clock(overrides: Partial<WhyNotStableClock> = {}): WhyNotStableClock {
    return {
        label: "Takt Batches: 2 output swings in a row",
        verdict: "stable",
        meets_target_rate: true,
        assessment: { holds: true, items_per_second: 7.5, disturbance_trial: { survives: true, broken_by: [] } },
        moving_belt: false,
        expected_output_items: 176,
        as_built_output: { items: 176 },
        spare_time: null,
        full_output_chests: [],
        export_shortfalls: [],
        ...overrides,
    };
}

/** A clock that holds the target and does not get back after the `broken_by` losses */
function noRecovery(broken_by: string[], overrides: Partial<WhyNotStableClock> = {}): WhyNotStableClock {
    return clock({
        verdict: "no recovery",
        meets_target_rate: false,
        assessment: { holds: true, items_per_second: 7.5, disturbance_trial: { survives: false, broken_by } },
        ...overrides,
    });
}

const moving: WhyNotStableBuild = { target_items_per_second: 7.5, not_made: [] };

describe("why the selected clock does not meet goal 1", () => {
    it("is not said of a clock that meets it", () => {
        expect(whyNotStable([clock()], 0, moving)).toBeNull();
        // on a build with a deadlock risk a clock that does not recover meets it too (see ClockRanking.meets_target_rate)
        expect(whyNotStable([noRecovery(["coal stops arriving"], { meets_target_rate: true })], 0, moving)).toBeNull();
        expect(whyNotStable([], 0, moving)).toBeNull();
    });

    it("is the moving lane phases of a moving-belt clock that holds from the modeled start and not from another lane phase", () => {
        const unstable = clock({
            label: "Takt Batches: 1 output swing in a row", verdict: "unstable", meets_target_rate: false, moving_belt: true,
            assessment: { holds: false, items_per_second: 7.5, disturbance_trial: null },
            failed_pickup_phases: { "inserter:2": [3, 0] },
            as_built_output: { items: 176, repeat_window_cycles: 6, repeat_output_items: 880 },
        });
        expect(whyNotStable([unstable], 0, moving)).toEqual({
            cause: "moving lane phases",
            message: "The recommended clock (Takt Batches: 1 output swing in a row) is made for a moving belt. It holds the setpoint from the "
                + "modeled start, but not when the lanes reach inserter 2 in another phase: from such a start it moves 880 of 1056 "
                + "items over 6 periods. In the game a belt's lanes reach the pickups in whatever phase they happen to have, so the "
                + "build can fall short.",
        });
        // no advice about an answer for the belts of the whole build
        expect(whyNotStable([unstable], 0, moving)?.message).not.toMatch(/Backed up|generate again/);
        // without the as-built output the shortfall is left out; a failure of one window cycle is told per window cycle
        expect(whyNotStable([{ ...unstable, as_built_output: undefined }], 0, moving)?.message).toContain("in another phase. In the game");
        expect(whyNotStable([{ ...unstable, as_built_output: { items: 160 }, failed_pickup_phases: { "inserter:2": [1, 5], "inserter:4": [0, 0] } }], 0, moving)?.message)
            .toContain("reach inserters 2 and 4 in another phase: from such a start it moves 160 of 176 items a period.");
    });

    it("counts the shortfall of a fluid setpoint in fluid", () => {
        const fluid = clock({ verdict: "unstable", meets_target_rate: false, moving_belt: true, expected_output_items: 150, failed_pickup_phases: { "inserter:2": [3, 0] },
            assessment: { holds: false, items_per_second: 7.5, disturbance_trial: null, product_kind: "fluid" }, as_built_output: { items: 120 } });
        expect(whyNotStable([fluid], 0, moving)?.message).toContain("it moves 120 of 150 fluid a period.");
    });

    it("is no recovery for a clock that holds the target and does not get back after the losses it names", () => {
        expect(whyNotStable([noRecovery(["coal stops arriving"])], 0, moving)).toEqual({
            cause: "no recovery",
            message: "The recommended clock (Takt Batches: 2 output swings in a row) holds the setpoint, but does not go back to "
                + "it by itself after coal stops arriving. A buffer, or a faster machine, lets it catch up.",
        });
        // a moving-belt clock that misses a loss is no recovery too: the loss trials run from the cold start only
        expect(whyNotStable([noRecovery(["tungsten ore stops arriving"], { moving_belt: true })], 0, moving)?.cause).toBe("no recovery");
    });

    it("names the losses that were not tried once one broke the clock", () => {
        const stopped = noRecovery(["coal stops arriving"], {
            assessment: { holds: true, items_per_second: 7.5, disturbance_trial: { survives: false, broken_by: ["coal stops arriving"],
                not_tried: ["iron plate stops arriving", "iron gear wheel is not taken away"] } },
        });
        expect(whyNotStable([stopped], 0, moving)?.message).toBe("The recommended clock (Takt Batches: 2 output swings in a row) holds "
            + "the setpoint, but does not go back to it by itself after coal stops arriving. Not tried, since one failure is enough: "
            + "iron plate stops arriving, iron gear wheel is not taken away. A buffer, or a faster machine, lets it catch up.");
    });

    it("names only the losses it does not get back from, of a clock that gets back from some", () => {
        // the verdict lists the losses that break it; the ones it gets back from are not in it (see verdictOf)
        const message = whyNotStable([noRecovery(["iron ore stops arriving", "iron gear wheel is not taken away"])], 0, moving)!.message;
        expect(message).toContain("after iron ore stops arriving, or after iron gear wheel is not taken away.");
        expect(message).not.toContain("coal");
    });

    it("adds the spare time of a machine that takes longer to make up a period than a build is given to get back", () => {
        const spare = (spare_ticks: number, working_ticks: number) => whyNotStable(
            [noRecovery(["tungsten ore stops arriving"], { spare_time: { machine: "the foundry that makes metallurgic-science-pack", spare_ticks, working_ticks, recovery_window_cycles: 40 } })],
            0, moving)!.message;
        expect(spare(1, 319)).toContain("after tungsten ore stops arriving. The foundry that makes metallurgic-science-pack crafts 319 ticks of a period "
            + "and has 1 tick to spare: making up one period it lost takes it 319 periods, more than the 40 a build is given to go back to its rate. "
            + "That is too little to make up what it lost. A buffer, or a faster machine, lets it catch up.");
        expect(spare(0, 320)).toContain("making up one period it lost takes it forever");
        // 146 ticks of crafting made up at 14 a window cycle take 11 window cycles: within the 40
        expect(spare(14, 146)).toMatch(/after tungsten ore stops arriving\.$/);
        expect(spare(8, 320)).toMatch(/after tungsten ore stops arriving\.$/);
    });

    it("leaves the spare time and the advice out where the trial that broke the clock did not fall short: it put down more than its expected output", () => {
        const spare_time = { machine: "the assembling machine that makes grenade", spare_ticks: 2, working_ticks: 97, recovery_window_cycles: 40 };
        const count = (over: boolean) => ({ loss: { kind: "output" as const, items: [{ name: "grenade", quality: "normal" as const }] }, planned: 16, run: 16, recovered: 1,
            first_not_recovered: { cut_at: 0, loss_ticks: 32000, until_stopped: true, ...(over && { over: true as const }) } });
        const broken = (trial_counts: ReturnType<typeof count>[]) => whyNotStable([noRecovery(["grenade is not taken away"], {
            spare_time, assessment: { holds: true, items_per_second: 7.5, disturbance_trial: { survives: false, broken_by: ["grenade is not taken away"], trial_counts } },
        })], 0, moving)!.message;
        expect(broken([count(true)])).toMatch(/after grenade is not taken away\.$/);
        expect(broken([count(false)])).toContain("has 2 ticks to spare");
        // one loss over and one short: the short one is what the spare time tells of
        expect(broken([count(true), count(false)])).toContain("has 2 ticks to spare");
        expect(broken([count(true), count(false)])).toMatch(/lets it catch up\.$/);
    });

    it("says so of a clock off its expected output in the run the losses are tried on", () => {
        expect(whyNotStable([noRecovery([])], 0, moving)?.message).toBe("The recommended clock (Takt Batches: 2 output swings in a row) holds "
            + "the setpoint, but was off its expected output in the run the loss trials are made on, so whether it goes back to it by itself "
            + "after a supply stop or an output blockage is not known.");
    });

    it("is nothing holds where no clock holds the target, with the closest rate and the clocks that could not be made", () => {
        const not_made: NotMadeClock[] = [
            { id: "even-hands", label: "Time-Division Windows", reason: "only made where every inserter takes from a machine or a chest; inserter 6 takes from a belt" },
            { id: "shifted-swings", label: "Phase-Shifted Batch", reason: "no Phase-Shifted Batch passes the clock-only check" },
        ];
        const short = clock({ label: "Takt Batches: 1 output swing in a row", verdict: "unstable", meets_target_rate: false,
            assessment: { holds: false, items_per_second: 30.363636, disturbance_trial: null } });
        expect(whyNotStable([clock({ verdict: "unstable", meets_target_rate: false, assessment: { holds: false, items_per_second: 20, disturbance_trial: null } }), short],
            1, { target_items_per_second: 40, not_made })).toEqual({
            cause: "nothing holds",
            message: "No clock holds the setpoint of 40 a second. The closest, Takt Batches: 1 output swing in a row, moves 30.36 a second, 9.64 "
                + "under the target. Not made: Time-Division Windows (only made where every inserter takes from a machine or a chest; "
                + "inserter 6 takes from a belt); Phase-Shifted Batch (no Phase-Shifted Batch passes the clock-only check).",
        });
        const over = { ...short, assessment: { ...short.assessment, items_per_second: 126.09375 } };
        expect(whyNotStable([over], 0, { target_items_per_second: 120, not_made: [] })?.message)
            .toBe("No clock holds the setpoint of 120 a second. The closest, Takt Batches: 1 output swing in a row, moves 126.09 a second, 6.09 over the target.");
    });

    it("adds to nothing holds that the user's own enable windows are the cause, where the note of the selected clock says so", () => {
        const own_windows_short = "Your own enable windows give the inserter that takes coal too little time in this clock.";
        const as_built = { holds: false, actual_output_items: 88, start_phases_checked: 12 };
        const view = { ...clock({ label: "Round robin", verdict: "unstable" }), ranking: { meets_target_rate: false } as ClockRanking, as_built,
            assessment: { holds: false, items_per_second: 3.75, disturbance_trial: null } };
        const listed = (note: object) => whyNotStableClockOf({ ...view, insights: [{}, note] });
        const nearest = "No clock holds the setpoint of 7.5 a second. The closest, Round robin, moves 3.75 a second, 3.75 under the target.";
        const message = (clocks: WhyNotStableClock[], not_made: NotMadeClock[] = []) => whyNotStable(clocks, 0, { ...moving, not_made });
        expect(message([listed({ own_windows_short })], [{ id: "a", label: "A", reason: "no" }])).toEqual({ cause: "nothing holds", message: `${nearest} ${own_windows_short} Not made: A (no).` });
        const untaken_cargo = "Deadlock risk: nothing takes coal out of rocket silo 1, so it may fill the silo and stop the build.";
        expect(whyNotStable([listed({ own_windows_short })], 0, { ...moving, untaken_cargo, not_made: [{ id: "a", label: "A", reason: "no" }] })?.message)
            .toBe(`${nearest} ${own_windows_short} ${untaken_cargo} Not made: A (no).`);
        expect(whyNotStable([noRecovery(["coal stops arriving"])], 0, { ...moving, untaken_cargo })?.message).not.toContain("Deadlock risk");
        // another cause keeps its text, also beside a clock that is short for this one
        expect(message([listed({}), listed({ own_windows_short })])?.message).toBe(nearest);
    });

    it("is nothing holds for a clock at the target that does not keep it up, one that is not made for a moving belt", () => {
        const start_dependent = clock({ verdict: "unstable", meets_target_rate: false, assessment: { holds: true, items_per_second: 7.5, disturbance_trial: null } });
        expect(whyNotStable([start_dependent], 0, moving)).toEqual({
            cause: "nothing holds",
            message: "No clock holds the setpoint of 7.5 a second. The closest, Takt Batches: 2 output swings in a row, moves 7.5 a "
                + "second from the modeled start, and does not keep it up from every start.",
        });
        // a moving-belt clock that fails a clock offset, not a lane phase, is not told as the lane phases
        expect(whyNotStable([{ ...start_dependent, moving_belt: true }], 0, moving)?.cause).toBe("nothing holds");
    });

    it("is nothing holds for a stable clock off the target, and for one that does not recover at another rate", () => {
        expect(whyNotStable([clock({ meets_target_rate: false, assessment: { holds: true, items_per_second: 7.4, disturbance_trial: null } })], 0, moving)?.message)
            .toContain("moves 7.4 a second, 0.1 under the target.");
        expect(whyNotStable([noRecovery(["coal stops arriving"], { assessment: { holds: true, items_per_second: 8,
            disturbance_trial: { survives: false, broken_by: ["coal stops arriving"] } } })], 0, moving)?.cause).toBe("nothing holds");
    });

    // Thaeln's cell 07: the stable observed windows clock over the target is selected before an unstable one under it
    it("is nothing holds for a stable clock over the target, selected before nearer ones, with how far over it runs", () => {
        const over = clock({ label: "Time-Study Windows: 6 output swings in a row", meets_target_rate: false, stable_above_target: true,
            assessment: { holds: true, items_per_second: 82.286, disturbance_trial: { survives: true, broken_by: [] } } });
        expect(whyNotStable([over], 0, { target_items_per_second: 80.41875, not_made: [] })).toEqual({
            cause: "nothing holds",
            message: "No clock holds the setpoint of 80.42 a second. The recommended one, Time-Study Windows: 6 output swings in a row, is "
                + "stable and moves 82.29 a second, 1.87 (2.32%) over the target: a stable clock over the target is picked before a clock "
                + "nearer to it that is unstable or runs under it.",
        });
    });
});

// A clock with no enable windows makes what the build makes unclocked; the clocks carry their rankings, which the selection reads
describe("why no clock is stable, where a clock with no enable windows is listed", () => {
    const target: WhyNotStableBuild = { target_items_per_second: 10, not_made: [] };
    const ranking = (rate_off_target: number, more: Partial<ClockRanking> = {}): ClockRanking => ({ meets_target_rate: false, rate_off_target,
        holds_expected_output: false, wake_ups_per_minute: null, window_count: 4, ...more });
    /** An unstable clock at `rate` a second against the target of 10, with enable windows unless its ranking says otherwise */
    const at = (label: string, rate: number, more: Partial<ClockRanking> = {}, overrides: Partial<WhyNotStableClock> = {}) => clock({ label, verdict: "unstable",
        meets_target_rate: false, assessment: { holds: false, items_per_second: rate, disturbance_trial: null }, ranking: ranking(rate - 10, more), ...overrides });
    const NO_WINDOWS = { no_enable_windows: true as const, window_count: 0 };

    it("names the clock with enable windows that is selected as the closest of those, where a clock with none is nearer", () => {
        const windowed = at("Takt Batches: 1 output swing in a row", 7.81);
        const nearer = at("Euclidean Swings", 11.66, NO_WINDOWS);
        expect(whyNotStable([nearer, windowed], 1, target)).toEqual({
            cause: "nothing holds",
            message: "No clock holds the setpoint of 10 a second. The closest clock with enable windows, Takt Batches: 1 output swing in a row, "
                + "moves 7.81 a second, 2.19 under the target.",
        });
    });

    const SETPOINT = "No clock holds the setpoint of 10 a second. ";
    const NONE_MADE = "No clock with enable windows was made";
    /** The explanation of the only clock listed: its cause, what it says after the setpoint, and every figure in that part, in order */
    const explain = (only: WhyNotStableClock) => {
        const { cause, message } = whyNotStable([only], 0, target)!;
        expect(message.startsWith(SETPOINT), message).toBe(true);
        const reason = message.slice(SETPOINT.length);
        return { cause, reason, figures: reason.match(/\d+(?:\.\d+)?%?/g) ?? [] };
    };
    /** A clock with no enable windows whose unclocked run moves `rate` a second */
    const unclocked = (rate: number, overrides: Partial<WhyNotStableClock> = {}) => at("Euclidean Swings", rate, NO_WINDOWS, overrides);

    it("says that no clock with enable windows was made and gives no rate, where the unclocked run was not checked", () => {
        const unchecked = unclocked(12.34, { as_built_output: undefined });
        expect(whyNotStable([unchecked], 0, target)).toEqual({
            cause: "nothing holds",
            message: "No clock holds the setpoint of 10 a second. No clock with enable windows was made, and the unclocked run was not checked.",
        });
        const { reason, figures } = explain(unchecked);
        expect(figures).toEqual([]);
        expect(reason).not.toMatch(/moves|(?:at|over|under) the target/);
    });

    it("says that no clock with enable windows was made, with the unclocked run at the target", () => {
        const { cause, reason, figures } = explain(unclocked(10));
        expect(cause).toBe("nothing holds");
        expect(reason).toContain(NONE_MADE);
        expect(reason).toContain("The unclocked run moves 10 a second, at the target, but does not hold it.");
        expect(figures).toEqual(["10"]);
        expect(reason).not.toMatch(/(?:over|under) the target/);
    });

    it.each([
        { direction: "over", wrong: "under", rate: 11.66, difference: "1.66" },
        { direction: "under", wrong: "over", rate: 7.5, difference: "2.5" },
    ])("says that no clock with enable windows was made, with the unclocked run $direction the target", ({ direction, wrong, rate, difference }) => {
        const { cause, reason, figures } = explain(unclocked(rate));
        expect(cause).toBe("nothing holds");
        expect(reason).toContain(NONE_MADE);
        expect(reason).toContain(`The unclocked run moves ${rate} a second, ${difference} ${direction} the target.`);
        expect(figures).toEqual([`${rate}`, difference]);
        expect(reason).not.toMatch(new RegExp(`(?:at|${wrong}) the target`));
    });

    describe("a stable clock over the target with no enable windows", () => {
        const SELECTED_BECAUSE = ": a stable clock over the target is picked before a clock nearer to it that is unstable or runs under it.";
        const stableOver = (overrides: Partial<WhyNotStableClock> = {}) => at("Euclidean Swings", 12.34, { ...NO_WINDOWS, stable_above_target: true, holds_expected_output: true },
            { verdict: "stable", stable_above_target: true, assessment: { holds: true, items_per_second: 12.34, disturbance_trial: { survives: true, broken_by: [] } }, ...overrides });

        it("is told as stable with why it is selected and no rate, where its unclocked run was not checked", () => {
            const { cause, reason, figures } = explain(stableOver({ as_built_output: undefined }));
            expect(cause).toBe("nothing holds");
            expect(reason).toContain(`The recommended one, Euclidean Swings, is stable${SELECTED_BECAUSE}`);
            expect(figures).toEqual([]);
            expect(reason).not.toContain("moves");
        });

        // control
        it("is told with its rate, difference and percentage, where its unclocked run was checked", () => {
            const { cause, reason, figures } = explain(stableOver({ as_built_output: { items: 176 } }));
            expect(cause).toBe("nothing holds");
            expect(reason).toContain("The recommended one, Euclidean Swings, is stable and moves 12.34 a second, 2.34 (23.4%) over the target");
            expect(reason).toContain(SELECTED_BECAUSE);
            expect(figures).toEqual(["12.34", "2.34", "23.4%"]);
        });
    });

    // control
    it("names the selected clock as the closest of all, where the nearer clock has enable windows too", () => {
        const windowed = at("Takt Batches: 1 output swing in a row", 7.81);
        const told = whyNotStable([at("Pitch Pickups", 11.66), windowed], 1, target);
        expect(told).toEqual({
            cause: "nothing holds",
            message: "No clock holds the setpoint of 10 a second. The closest, Takt Batches: 1 output swing in a row, moves 7.81 a second, 2.19 under the target.",
        });
        expect(told?.message).not.toContain("The closest clock with enable windows");
    });
});

const chest1: FullOutputChest = { chest_id: 1, chest_type: ChestType.BUFFER_CHEST, name: "Chest 1", item: { name: "electromagnetic-science-pack", quality: "normal" },
    item_label: "electromagnetic science pack", held: 9600, capacity: 9600, inserter_ids: [1, 2] };

describe("an output chest that fills up", () => {
    const full = (chests: FullOutputChest[], overrides: Partial<WhyNotStableClock> = {}) => clock({ verdict: "unstable", meets_target_rate: false,
        assessment: { holds: false, items_per_second: 0, disturbance_trial: null }, full_output_chests: chests, ...overrides });
    const build: WhyNotStableBuild = { target_items_per_second: 48, not_made: [{ id: "even-hands", label: "Time-Division Windows", reason: "not made." }] };

    it("is told as the cause, with the chest as the form names it, its numbers with thousands separators and the clocks not made", () => {
        expect(whyNotStable([full([chest1])], 0, build)).toEqual({
            cause: "output chest full",
            message: "No clock holds the setpoint of 48 a second: Chest 1 fills up. Nothing takes any electromagnetic science pack out of it, "
                + "so it holds 9,600 of 9,600 and inserters 1 and 2 have nowhere to drop. The closest, Takt Batches: 2 output swings in "
                + "a row, moves 0 a second, 48 under the target. Use an infinity chest, or add an inserter that takes the items out, and "
                + "generate again. Not made: Time-Division Windows (not made).",
        });
    });

    it("does not advise an infinity chest where the full chest is an infinity chest that a belt fills", () => {
        const infinity: FullOutputChest = { ...chest1, chest_type: ChestType.INFINITY_CHEST };
        const message = whyNotStable([full([infinity])], 0, { ...build, belt_buffer_chests: [1] } as WhyNotStableBuild)!.message;
        expect(message).not.toContain("Use an infinity chest");
        expect(message).toContain("48 under the target. Add an inserter that takes the items out, and generate again.");
    });

    it("still advises an infinity chest where the full chest is no infinity chest that a belt fills", () => {
        expect(whyNotStable([full([chest1])], 0, { ...build, belt_buffer_chests: [2] } as WhyNotStableBuild)!.message)
            .toContain("Use an infinity chest, or add an inserter that takes the items out, and generate again.");
    });

    it("names the chests an infinity chest is advised for where only some full chests are infinity chests that a belt fills", () => {
        const infinity: FullOutputChest = { ...chest1, chest_type: ChestType.INFINITY_CHEST };
        const chest2: FullOutputChest = { ...chest1, chest_id: 2, name: "Chest 2" };
        expect(whyNotStable([full([infinity, chest2])], 0, { ...build, belt_buffer_chests: [1] } as WhyNotStableBuild)!.message)
            .toContain("48 under the target. Use an infinity chest for Chest 2, or add an inserter that takes the items out, and generate again.");
    });

    it("names each chest, a car by its type, and an inserter alone in the singular", () => {
        const car: FullOutputChest = { ...chest1, chest_id: 2, chest_type: ChestType.CAR, name: "Car 2", item: { name: "iron-plate", quality: "normal" }, item_label: "iron plate",
            held: 79999, capacity: 80000, inserter_ids: [3] };
        const message = whyNotStable([full([chest1, car])], 0, { ...build, not_made: [] })!.message;
        expect(message).toContain("Chest 1 fills up. Nothing takes any electromagnetic science pack out of it, so it holds 9,600 of 9,600 and "
            + "inserters 1 and 2 have nowhere to drop. Car 2 fills up. Nothing takes any iron plate out of it, so it holds 79,999 of 80,000 "
            + "and inserter 3 has nowhere to drop. The closest");
    });

    it("names the chest by its kind and what it holds, and the inserters by what they drop, where the build's names are carried", () => {
        const entity_names = { "chest:1": "buffer chest that holds electromagnetic science pack",
            "inserter:1": "inserter (inserter 1) that drops electromagnetic science pack into a chest", "inserter:2": "inserter (inserter 2) that drops electromagnetic science pack into a chest" };
        expect(whyNotStable([full([chest1])], 0, { ...build, entity_names })?.message).toContain("The buffer chest that holds electromagnetic science pack fills up. "
            + "Nothing takes any electromagnetic science pack out of it, so it holds 9,600 of 9,600 and the inserters (1 and 2) that drop electromagnetic science pack "
            + "into a chest have nowhere to drop.");
    });

    it("comes before the other causes, and is not said of a clock that meets the target or was not found with a full chest", () => {
        expect(whyNotStable([full([chest1], { moving_belt: true })], 0, build)?.cause).toBe("output chest full");
        expect(whyNotStable([full([chest1], { meets_target_rate: true })], 0, build)).toBeNull();
        expect(whyNotStable([full([])], 0, build)?.cause).toBe("nothing holds");
    });

    it("is read from the as-built check of the alternative", () => {
        const view = { label: "x", verdict: "unstable" as const, ranking: { meets_target_rate: false, rate_off_target: -4, holds_expected_output: false, wake_ups_per_minute: null, window_count: 4 },
            assessment: { holds: false, items_per_second: 0, disturbance_trial: null }, expected_output_items: 4, insights: [] };
        const as_built = { holds: false, actual_output_items: 0, start_phases_checked: 1, full_output_chests: [chest1] };
        expect(whyNotStableClockOf({ ...view, as_built }).full_output_chests).toEqual([chest1]);
        expect(whyNotStableClockOf({ ...view, as_built: undefined }).full_output_chests).toEqual([]);
    });
});

const circuits: ExportShortfall = { belt_id: 2, item: { name: "electronic-circuit", quality: "normal" }, item_label: "electronic circuit", expected_per_second: 80, delivered_per_second: 73.4,
    inserter_ids: [16, 17] };

describe("an export belt that gets less than it is taken off at", () => {
    const short = (shortfalls: ExportShortfall[], overrides: Partial<WhyNotStableClock> = {}) => clock({ verdict: "unstable", meets_target_rate: false,
        assessment: { holds: false, items_per_second: 80, disturbance_trial: null }, export_shortfalls: shortfalls, ...overrides });
    const build: WhyNotStableBuild = { target_items_per_second: 80, not_made: [] };

    it("is told as the cause, with the belt, the item and both rates", () => {
        expect(whyNotStable([short([circuits])], 0, build)).toEqual({
            cause: "export belt short",
            message: "The recommended clock (Takt Batches: 2 output swings in a row) moves 80 a second, but Belt 2 gets 73.4 a second of electronic circuit, "
                + "and 80 a second is taken off it (inserters 16 and 17 fill it).",
        });
    });

    it("names the belt and the inserters by their items where the build's names are carried", () => {
        const entity_names = { "belt:2": "electronic circuit belt", "inserter:16": "inserter (inserter 16) that drops electronic circuit",
            "inserter:17": "inserter (inserter 17) that drops electronic circuit" };
        expect(whyNotStable([short([circuits])], 0, { ...build, entity_names })?.message).toBe("The recommended clock (Takt Batches: 2 output swings in a row) "
            + "moves 80 a second, but the electronic circuit belt gets 73.4 a second of electronic circuit, and 80 a second is taken off it "
            + "(the inserters (16 and 17) that drop electronic circuit fill it).");
    });

    it("gives the rates as many decimals as tell them apart", () => {
        expect(whyNotStable([short([{ ...circuits, expected_per_second: 4 / 3 + 0.0016, delivered_per_second: 4 / 3 }])], 0, build)?.message)
            .toContain("Belt 2 gets 1.333 a second of electronic circuit, and 1.335 a second is taken off it");
    });

    it("names an inserter alone in the singular, and each belt", () => {
        const cable: ExportShortfall = { ...circuits, belt_id: 3, item_label: "copper cable", expected_per_second: 1, delivered_per_second: 0.5, inserter_ids: [4] };
        expect(whyNotStable([short([circuits, cable])], 0, build)?.message).toContain(
            "and 80 a second is taken off it (inserters 16 and 17 fill it). Belt 3 gets 0.5 a second of copper cable, and 1 a second is taken off it (inserter 4 fills it).");
    });

    it("names every belt of a product on several, and what the build takes back", () => {
        const sticks: ExportShortfall = { belt_id: 2, belt_ids: [2, 3], item: { name: "iron-stick", quality: "normal" }, item_label: "iron stick",
            expected_per_second: 8, delivered_per_second: 5.5, inserter_ids: [4, 5], taker_ids: [6] };
        expect(whyNotStable([short([sticks])], 0, build)?.message).toContain("but Belts 2 and 3 get 5.5 a second of iron stick together, "
            + "and 8 a second is taken off them (inserters 4 and 5 fill them). This leaves out what the build takes back itself (inserter 6).");
        const { belt_ids: _belts, ...on_one } = sticks;
        expect(whyNotStable([short([on_one])], 0, build)?.message).toContain("but Belt 2 gets 5.5 a second of iron stick, "
            + "and 8 a second is taken off it (inserters 4 and 5 fill it). This leaves out what the build takes back itself (inserter 6).");
    });

    it("is told of a clock above the target too, which makes enough and still leaves the belt short", () => {
        const at = (items_per_second: number) => whyNotStable([short([circuits], { assessment: { holds: false, items_per_second, disturbance_trial: null } })], 0, build);
        expect(at(80.01)).toEqual({ cause: "export belt short", message: expect.stringContaining("moves 80.01 a second, but Belt 2 gets 73.4 a second") as string });
        expect(at(96)?.cause).toBe("export belt short");
        expect(at(79.99)?.cause).toBe("nothing holds");
    });

    it("is not said of a clock that is under the target, or that meets it", () => {
        expect(whyNotStable([short([circuits], { assessment: { holds: false, items_per_second: 65, disturbance_trial: null } })], 0, build)?.cause).toBe("nothing holds");
        expect(whyNotStable([short([circuits], { meets_target_rate: true })], 0, build)).toBeNull();
    });

    it("is read from the as-built check of the alternative", () => {
        const view = { label: "x", verdict: "unstable" as const, ranking: { meets_target_rate: false, rate_off_target: -4, holds_expected_output: false, wake_ups_per_minute: null, window_count: 4 },
            assessment: { holds: false, items_per_second: 80, disturbance_trial: null }, expected_output_items: 4, insights: [] };
        const as_built = { holds: false, actual_output_items: 4, start_phases_checked: 1, export_shortfalls: [circuits] };
        expect(whyNotStableClockOf({ ...view, as_built }).export_shortfalls).toEqual([circuits]);
        expect(whyNotStableClockOf({ ...view, as_built: undefined }).export_shortfalls).toEqual([]);
    });
});

describe("what the summary reads of a clock", () => {
    it("reads the alternative's fields under their names", () => {
        const assessment = { holds: false, items_per_second: 7.5, disturbance_trial: null };
        const ranking = { meets_target_rate: false, rate_off_target: 0, holds_expected_output: false, wake_ups_per_minute: null, window_count: 4 };
        expect(whyNotStableClockOf({
            label: "Takt Batches: 1 output swing in a row", verdict: "unstable", ranking, assessment,
            belt: { kind: "moving" },
            as_built: { holds: false, actual_output_items: 176, start_phases_checked: 1, failed_start_offset: 0,
                failed_pickup_phases: { "inserter:2": [3, 0] }, repeat_window_cycles: 6, repeat_output_items: 880 },
            expected_output_items: 176,
            insights: [{}, { spare_time: { machine: "the assembling-machine-3 that makes automation-science-pack", spare_ticks: 3, working_ticks: 160, recovery_window_cycles: 40 } }],
        })).toEqual({
            label: "Takt Batches: 1 output swing in a row", verdict: "unstable", meets_target_rate: false, ranking, assessment, moving_belt: true,
            failed_pickup_phases: { "inserter:2": [3, 0] }, expected_output_items: 176,
            as_built_output: { items: 176, repeat_window_cycles: 6, repeat_output_items: 880 },
            spare_time: { machine: "the assembling-machine-3 that makes automation-science-pack", spare_ticks: 3, working_ticks: 160, recovery_window_cycles: 40 },
            full_output_chests: [], export_shortfalls: [],
        });
    });

    it("takes a clock without a belt, or kept before its belt was, for one not made for a moving belt", () => {
        const view = { label: "Time-Study Windows", verdict: "stable" as const,
            ranking: { meets_target_rate: true, rate_off_target: 0, holds_expected_output: true, wake_ups_per_minute: null, window_count: 4 },
            assessment: { holds: true, items_per_second: 1, disturbance_trial: null }, as_built: null, expected_output_items: 4, insights: [] };
        expect(whyNotStableClockOf(view)).toEqual({ label: "Time-Study Windows", verdict: "stable", meets_target_rate: true, ranking: view.ranking,
            assessment: view.assessment, moving_belt: false, expected_output_items: 4, spare_time: null,
            full_output_chests: [], export_shortfalls: [] });
        expect(whyNotStableClockOf({ ...view, belt: { kind: "backed_up" } }).moving_belt).toBe(false);
    });
});

describe("results that are not all taken out of the container a machine places them into", () => {
    const build: WhyNotStableBuild = { target_items_per_second: 2, not_made: [] };
    const taken = (overrides: Partial<WhyNotStableClock> = {}) => clock({ label: "Exhaust: 12 input swings in a row", verdict: "unstable",
        meets_target_rate: false, assessment: { holds: false, items_per_second: 2, disturbance_trial: null },
        results_taken: [{ machine_id: "machine:1", machine_name: "recycler that makes scrap recycling", waiting_ticks: 240, takers: [
            { items: [{ name: "iron-gear-wheel", quality: "normal" }], inserter_ids: ["inserter:1"], expected_items: 2150.4, taken_items: 2144, short: false },
            { items: [{ name: "processing-unit", quality: "normal" }, { name: "holmium-ore", quality: "normal" }], item_labels: ["processing unit", "holmium ore"], inserter_ids: ["inserter:10"], expected_items: 107.5,
                taken_items: 52, short: true },
        ] }], ...overrides });

    it("is told as the cause, with the ticks the machine waited and the inserters that fell behind", () => {
        expect(whyNotStable([taken()], 0, build)).toEqual({
            cause: "results not taken out",
            message: "The recommended clock (Exhaust: 12 input swings in a row) brings in 2 a second, but its results are not all taken out as "
                + "they come: The recycler that makes scrap recycling waited 240 ticks with a result its container had no room for. Inserter 10 took 52 of the 108 processing unit "
                + "and holmium ore the crafts gave.",
        });
    });

    it("says that the clock makes its rate where the build counts what it makes, and brings it in where it counts what it destroys", () => {
        expect(whyNotStable([taken()], 0, { ...build, counts: "made" })?.message).toContain("in a row) makes 2 a second, but its results are not all taken out");
        expect(whyNotStable([taken()], 0, { ...build, counts: "destroyed" })?.message).toContain("in a row) brings in 2 a second, but its results are not all taken out");
    });

    it("names the machine by its number in a result made before its name was kept", () => {
        const before = taken({ results_taken: [{ machine_id: "machine:1", waiting_ticks: 240, takers: [] }] });
        expect(whyNotStable([before], 0, build)?.message).toContain("they come: Machine 1 waited 240 ticks");
    });

    it("is not said of a clock that is off the target, or whose results were all taken", () => {
        expect(whyNotStable([taken({ assessment: { holds: false, items_per_second: 1.5, disturbance_trial: null } })], 0, build)?.cause).toBe("nothing holds");
        expect(whyNotStable([taken({ results_taken: [{ machine_id: "machine:1", waiting_ticks: 0, takers: [] }] })], 0, build)?.cause).toBe("nothing holds");
    });
});

describe("why the selected clock does not meet goal 1 where a copy's side belt is full at its join", () => {
    it("names the full join, not a lane the copies share", () => {
        const text = "The side belt of copy 4 from the entry is full at its join onto the output belt. Its output inserter waits for room in "
            + "80 of its 320 swings in 60 periods. It misses 40 of the 360 swings its target needs.";
        const loss = { belt_id: 1, lane: 1, lane_end: "dead_end" as const, run_as: "dead_end" as const, item: { name: "iron-gear-wheel", quality: "normal" as const }, copies: 9, copy: 4,
            inserter_id: 1, items: 2688, alone_items: 3024, swings: 168, alone_swings: 189, short_swings: 0, window_cycles: 60, flow: { x: 1, y: 0 },
            join_full: { held_hands: 80, hands: 320, target_swings: 360 }, text };
        const unstable = clock({ verdict: "unstable", meets_target_rate: false,
            assessment: { holds: true, items_per_second: 7.5, disturbance_trial: null, shared_lane_losses: [loss] } });
        expect(whyNotStable([unstable], 0, moving)).toEqual({
            cause: "join full",
            message: `The recommended clock (Takt Batches: 2 output swings in a row) holds the setpoint on one copy, but not on its output belt. ${text} `
                + "A clock needs output swings that the side belt takes in time, or the side belt needs more room before its join.",
        });
    });
});

describe("a loss on a lane that the inserters of the build take from", () => {
    const text = "Inserter 31 does not get sufficient items.";
    const messageOf = (copies: number) => {
        const loss = { copies, copy: 1, text } as unknown as NonNullable<WhyNotStableClock["assessment"]["shared_lane_losses"]>[number];
        const short = clock({ verdict: "unstable", meets_target_rate: false,
            assessment: { holds: true, items_per_second: 48, disturbance_trial: null, shared_lane_losses: [loss] } });
        return whyNotStable([short], 0, { target_items_per_second: 48, not_made: [] })?.message;
    };

    it("speaks of no copies in a build of one copy", () => {
        expect(messageOf(1)).toBe("The recommended clock (Takt Batches: 2 output swings in a row) holds the setpoint when each inserter has the belt "
            + `to itself, but not when the inserters take from it together. ${text} A clock needs enable windows that give the lane more time, or the inserters need more lanes.`);
    });

    it("names the lane the copies share in a build of more", () => {
        expect(messageOf(2)).toContain("but not on a lane its copies share.");
    });
});

describe("a clock not made because its planning run moved nothing", () => {
    const refused_reason = "Its planning run moved no items in 5324 ticks. No enable window came from it.";
    const other: NotMadeClock = { id: "a", label: "A", reason: "R." };
    const refused: NotMadeClock = { id: "b", label: "B", reason: refused_reason, only_where_nothing_holds: true };
    const failing = (chests: FullOutputChest[]) => clock({ verdict: "unstable", meets_target_rate: false,
        assessment: { holds: false, items_per_second: 0, disturbance_trial: null }, full_output_chests: chests });
    const said = "No clock holds the setpoint of 48 a second: Chest 1 fills up. Nothing takes any electromagnetic science pack out of it, "
        + "so it holds 9,600 of 9,600 and inserters 1 and 2 have nowhere to drop. The closest, Takt Batches: 2 output swings in "
        + "a row, moves 0 a second, 48 under the target. Use an infinity chest, or add an inserter that takes the items out, and "
        + "generate again.";
    const nothing_holds = "No clock holds the setpoint of 48 a second. The closest, Takt Batches: 2 output swings in a row, moves 0 a second, "
        + "48 under the target.";

    it("is told with its reason where nothing holds, the reason's last full stop dropped", () => {
        expect(whyNotStable([failing([])], 0, { target_items_per_second: 48, not_made: [refused] })).toEqual({
            cause: "nothing holds",
            message: `${nothing_holds} Not made: B (Its planning run moved no items in 5324 ticks. No enable window came from it).`,
        });
    });

    it("is left out where an output chest fills up, and the other clocks not made are told", () => {
        expect(whyNotStable([failing([chest1])], 0, { target_items_per_second: 48, not_made: [other, refused] })).toEqual({
            cause: "output chest full", message: `${said} Not made: A (R).` });
        expect(whyNotStable([failing([chest1])], 0, { target_items_per_second: 48, not_made: [refused] })).toEqual({
            cause: "output chest full", message: said });
    });

    it("is told after the others where nothing holds", () => {
        expect(whyNotStable([failing([])], 0, { target_items_per_second: 48, not_made: [other, refused] })).toEqual({
            cause: "nothing holds",
            message: `${nothing_holds} Not made: A (R); B (Its planning run moved no items in 5324 ticks. No enable window came from it).`,
        });
    });
});
