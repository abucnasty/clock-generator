import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { generateClockAlternatives } from "./alternatives";
import { planClockAlternatives, runAlternative, runClockAlternativeTask } from "./alternatives-plan";
import type { AlternativeDefinition, ClockAlternative } from "./alternatives-types";
import { backwardSchedulingClocks } from "../candidates/backward-scheduling";
import { clockIdentity } from "../clock/clock-identity";
import { exploredClocksOf, isExplored, STRATEGY_STATUS } from "./explore";
import { quiet } from "../generate-blueprint-test-helpers";
import type { ClockRanking } from "../search";

const options = { logger: quiet, factorio_states: false, fuel_consumption_view: false };

/** An alternative with the ranking only, which is all the selection reads */
const ranked = (id: string, ranking: Partial<ClockRanking> = {}): ClockAlternative => ({
    id,
    ranking: { meets_target_rate: true, rate_off_target: 0, holds_expected_output: true, wake_ups_per_minute: 100, window_count: 10, ...ranking },
}) as unknown as ClockAlternative;
const run = (alternative: ClockAlternative) => ({ signature: alternative.id, alternatives: [alternative] });

describe("the explored clocks of a generation", () => {
    it("have no best clock where the explored strategies made none", () => {
        expect(exploredClocksOf(ranked("selected"), [], [], [])).toEqual({ alternatives: [], best_index: null, beats_selection: false, same_as_shipped: [], not_made: [] });
        const not_made = [{ id: "y", code: "other", sentence: "None." }];
        expect(exploredClocksOf(ranked("selected"), [null], ["x"], not_made)).toMatchObject({ best_index: null, beats_selection: false, same_as_shipped: ["x"], not_made });
    });

    it("beat the selected clock by the ranking that selects, a tie not beating it", () => {
        const selected = ranked("selected", { wake_ups_per_minute: 100 });
        const fewer = exploredClocksOf(selected, [run(ranked("a", { wake_ups_per_minute: 120 })), run(ranked("b", { wake_ups_per_minute: 40 }))], [], []);
        expect(fewer.best_index).toBe(1);
        expect(fewer.beats_selection).toBe(true);
        expect(exploredClocksOf(selected, [run(ranked("c", { wake_ups_per_minute: 100 }))], [], []).beats_selection).toBe(false);
        expect(exploredClocksOf(selected, [run(ranked("d", { wake_ups_per_minute: 101 }))], [], []).beats_selection).toBe(false);
        // goal 1 comes before the wake-ups
        expect(exploredClocksOf(selected, [run(ranked("e", { wake_ups_per_minute: 0, meets_target_rate: false }))], [], []).beats_selection).toBe(false);
    });
});

describe("Backward Scheduling", () => {
    /** The generation without the option and with it, which selects and lists the same */
    const both = async (path: string) => {
        const config = await loadConfigFromFile(path);
        const without = generateClockAlternatives(config, options);
        const { explored, ...with_option } = generateClockAlternatives(config, { ...options, explore_strategies: true });
        expect(without).not.toHaveProperty("explored");
        expect(with_option.alternatives.map(it => it.id)).toEqual(without.alternatives.map(it => it.id));
        expect(with_option.selected_index).toBe(without.selected_index);
        expect(with_option.not_made).toEqual(without.not_made);
        return { config, without, explored: explored! };
    };

    it("is the only explored strategy", () => {
        expect(Object.entries(STRATEGY_STATUS).filter(([, status]) => status === "explored").map(([id]) => id)).toEqual(["backward_scheduling"]);
    });

    it("gives its clocks with the option, and has no task without it", async () => {
        const { config, without, explored } = await both(config_paths.IRON_PLATE_80_CAR_CHEST);
        const ids = explored.alternatives.map(it => it.id);
        expect(ids.length).toBeGreaterThan(0);
        expect(ids.length).toBeLessThanOrEqual(6);
        expect(new Set(ids).size).toBe(ids.length);
        expect(explored.alternatives.every(it => it.strategy.id === "backward_scheduling" && it.strategy.tuning_method === "calculated")).toBe(true);
        expect(explored.alternatives.some(it => it.verdict === "stable")).toBe(true);
        expect(without.alternatives.map(it => it.strategy.id)).not.toContain("backward_scheduling");
        expect(planClockAlternatives(config, options).tasks.map(task => task.id)).not.toContain("backward-scheduling");
    }, 120_000);

    it("notes an accepted clock that is not stable, lists the later clocks after the first, and drops one with the same windows", async () => {
        const config = await loadConfigFromFile(config_paths.COPPER_CABLE_FAST);
        const { explored } = generateClockAlternatives(config, { ...options, explore_strategies: true });
        const [first, second] = explored!.alternatives.map(it => it.result);
        const { stability_check } = first;
        const unstable = { ...first, stability_check: { ...stability_check, holds: false, as_built: { ...stability_check.as_built!, holds: false } } };
        const clock = (number: number, result: typeof first): AlternativeDefinition =>
            ({ id: `made-${number}`, label: "Made", description: "", strategy: "backward_scheduling", clock_number: number, is_proven: true, run: () => result });
        const not_made: string[][] = [];
        const { run: made } = runAlternative({ ...clock(1, first), clocks: () => [clock(1, unstable), clock(2, second), clock(3, second)] }, config, quiet,
            undefined, undefined, undefined, ({ id, reason }, { code, verdict }) => { not_made.push([id, code, String(verdict), reason]); }, false);
        expect(made!.alternatives.map(it => [it.id, it.verdict])).toEqual([["backward_scheduling", "unstable"]]);
        expect(made!.also!.flatMap(it => it.alternatives).map(it => [it.id, it.verdict])).toEqual([["backward_scheduling_2", "stable"]]);
        expect(not_made).toEqual([["made-1", "proven_not_stable", "unstable",
            "Backward Scheduling made a clock that its own calculation accepted, but the simulator does not find it stable."]]);
    }, 120_000);

    it("has a task without the option once its status is shipped", async () => {
        const config = await loadConfigFromFile(config_paths.IRON_PLATE_80_CAR_CHEST);
        const statuses: Record<string, string> = STRATEGY_STATUS;
        statuses.backward_scheduling = "shipped";
        try {
            expect(planClockAlternatives(config, options).tasks.map(task => task.id)).toContain("backward-scheduling");
        } finally {
            statuses.backward_scheduling = "explored";
        }
    });

    it("does not list a clock as stable that its calculation accepted and the simulator refuses, and lists the later ones", async () => {
        const furnaces = await loadConfigFromFile(config_paths.ELECTRIC_FURNACE_20);
        // one of the two copies, so half of the rate
        const config = { ...furnaces, setpoint: { ...furnaces.setpoint, items_per_second: 10, copies: 1 } };
        const { explored } = generateClockAlternatives(config, { ...options, explore_strategies: true });
        const verdicts = explored!.alternatives.map(it => [it.id, it.verdict]);
        expect(verdicts).toContainEqual(["backward_scheduling_5", "no recovery"]);
        expect(verdicts).toContainEqual(["backward_scheduling_6", "stable"]);
        expect(explored!.not_made).toEqual([{ id: "backward-scheduling-5", code: "proven_not_stable",
            sentence: "Backward Scheduling made a clock that its own calculation accepted, but the simulator does not find it stable." }]);
        expect(explored!.alternatives[explored!.best_index!].verdict).toBe("stable");
    }, 120_000);

    it("gives the reason where it makes no clock", async () => {
        const { explored } = await both(config_paths.UTILITY_SCIENCE_120);
        expect(explored).toEqual({ alternatives: [], best_index: null, beats_selection: false, same_as_shipped: [], not_made: [{
            id: "backward-scheduling", code: "no_clock_proven",
            sentence: "Backward Scheduling made no clock: in the calculation, no clock kept the output at the setpoint from every start and after every stop.",
        }] });
    }, 120_000);

    it("gives a reason of its own where no planning run can be made on the period of its clocks", async () => {
        const cables = await loadConfigFromFile(config_paths.COPPER_CABLE_FAST);
        // more than the machine makes, so that no planning run can be made
        const config = { ...cables, setpoint: { ...cables.setpoint, items_per_second: { numerator: 97, denominator: 13 } } };
        expect(() => backwardSchedulingClocks(config, options)).toThrow(expect.objectContaining({
            message: "Backward Scheduling made no clock: no planning run of this build can be made on the period of its clocks.",
            reason: { code: "no_planning_run", period_ticks: 6240 },
        }));
    });
});

// A strategy marked explored here only. Time-Study Windows is offered on this sample, and makes a clock the other alternatives do not.
describe("a strategy that is explored", () => {
    const shipped_status = STRATEGY_STATUS.time_study_windows;
    const identityOf = (alternative: ClockAlternative) => JSON.stringify(clockIdentity(alternative.result.subtick ?? alternative.result));
    let config: Awaited<ReturnType<typeof loadConfigFromFile>>;
    let without: ReturnType<typeof generateClockAlternatives>;

    beforeAll(async () => {
        config = await loadConfigFromFile(config_paths.PROCESSING_UNIT_15_CHEST_FED);
        STRATEGY_STATUS.time_study_windows = "explored";
        without = generateClockAlternatives(config, options);
    });
    afterAll(() => { STRATEGY_STATUS.time_study_windows = shipped_status; });

    it("is marked by its status alone", () => {
        expect(isExplored("time_study_windows")).toBe(true);
        expect(isExplored("batched_swings")).toBe(false);
        expect(isExplored("coordinated_sources")).toBe(false);
    });

    it("is not planned or run without the option", () => {
        const plan = planClockAlternatives(config, options);
        expect(plan.tasks.map(task => task.id)).not.toContain("derived");
        expect(() => runClockAlternativeTask(config, plan.context, "derived", options)).toThrow("Unknown clock task");
        expect(without.explored).toBeUndefined();
    }, 120_000);

    it("is planned, run and reported with the option, and the selection is the one without it", () => {
        const plan = planClockAlternatives(config, { ...options, explore_strategies: true });
        expect(plan.tasks.find(task => task.id === "derived")).toMatchObject({ explored: true });
        expect(plan.tasks.filter(task => task.explored === true).map(task => task.id)).toEqual(["derived", "backward-scheduling"]);
        expect(runClockAlternativeTask(config, plan.context, "derived", { ...options, explore_strategies: true })).not.toBeNull();

        const explore = generateClockAlternatives(config, { ...options, explore_strategies: true });
        const { explored, ...selection } = explore;
        expect(explored).toBeDefined();
        expect(explored!.best_index).not.toBeNull();
        expect(new Set(explored!.alternatives.map(it => it.strategy.id))).toEqual(new Set(["time_study_windows", "backward_scheduling"]));
        // the shipped alternatives and the selected one are the ones without the option
        expect(selection.alternatives.map(it => it.id)).toEqual(without.alternatives.map(it => it.id));
        expect(selection.alternatives.map(identityOf)).toEqual(without.alternatives.map(identityOf));
        expect(selection.selected_index).toBe(without.selected_index);
        expect(selection.alternatives.some(it => it.strategy.id === "time_study_windows")).toBe(false);
        expect(selection.not_made).toEqual(without.not_made);
        expect(selection.why_not_stable).toEqual(without.why_not_stable);
        // and it beats the selection exactly when the ranking says so
        const selected = selection.alternatives[selection.selected_index];
        expect(explored).toEqual(exploredClocksOf(selected, [{ signature: "explored", alternatives: explored!.alternatives }], explored!.same_as_shipped, explored!.not_made));
    }, 300_000);
});
