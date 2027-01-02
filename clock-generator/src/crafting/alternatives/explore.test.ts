import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ComparisonOperator, EnableControlMode, RuleOperator, ValueReferenceType } from "../../common/enable-control-types";
import type { Config } from "../../config";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { generateClockAlternatives } from "./alternatives";
import { backwardSchedulingDefinition } from "./alternatives-definitions";
import { planClockAlternatives, runAlternative, runClockAlternativeTask } from "./alternatives-plan";
import type { AlternativeDefinition, ClockAlternative } from "./alternatives-types";
import { backwardSchedulingClocks } from "../candidates/backward-scheduling";
import { clockIdentity } from "../clock/clock-identity";
import { exploredClocksOf, isExplored, STRATEGY_STATUS } from "./explore";
import { quiet } from "../generate-blueprint-test-helpers";
import { withMakerLog, type MakerLogEvent } from "../run-log/maker-log";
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
    const isIts = (alternative: ClockAlternative) => alternative.strategy.id === "backward_scheduling";
    const identityOf = (alternative: ClockAlternative) => [alternative.id, alternative.verdict, JSON.stringify(clockIdentity(alternative.result.subtick ?? alternative.result))];

    it("runs last and changes no other clock, and its best clock can be selected", async () => {
        const config = await loadConfigFromFile(config_paths.IRON_PLATE_80_CAR_CHEST);
        const generated = generateClockAlternatives(config, options);
        STRATEGY_STATUS.backward_scheduling = "explored";
        let without: typeof generated;
        try {
            without = generateClockAlternatives(config, options);
        } finally {
            STRATEGY_STATUS.backward_scheduling = "shipped";
        }
        expect(without.alternatives.some(isIts)).toBe(false);
        expect(generated.alternatives.filter(it => !isIts(it)).map(identityOf)).toEqual(without.alternatives.map(identityOf));
        const ids = generated.alternatives.filter(isIts).map(it => it.id);
        expect(ids.length).toBeGreaterThan(0);
        expect(ids.length).toBeLessThanOrEqual(12);
        expect(new Set(ids).size).toBe(ids.length);
        const selected = generated.alternatives[generated.selected_index];
        expect(isIts(selected)).toBe(true);
        expect(selected.verdict).toBe("stable");
    }, 120_000);

    it("lists its clocks where no step between it and the searches has work, logs an accepted clock that is not stable, and drops one with the same windows", async () => {
        const config = await loadConfigFromFile(config_paths.COPPER_CABLE_FAST);
        const { alternatives } = generateClockAlternatives(config, options);
        const [first, second] = ["backward_scheduling", "backward_scheduling_2"].map(id => alternatives.find(it => it.id === id)!.result);
        const { stability_check } = first;
        const unstable = { ...first, stability_check: { ...stability_check, holds: false, as_built: { ...stability_check.as_built!, holds: false } } };
        const clock = (number: number, result: typeof first): AlternativeDefinition =>
            ({ id: `made-${number}`, label: "Made", description: "", strategy: "backward_scheduling", clock_number: number, is_proven: true, run: () => result });
        const not_made: string[] = [], events: MakerLogEvent[] = [];
        const { run: made } = withMakerLog(event => events.push(event), () => runAlternative({ ...clock(1, first), clocks: () => [clock(1, unstable), clock(2, second), clock(3, second)] }, config, quiet,
            undefined, undefined, undefined, ({ id }) => { not_made.push(id); }, false));
        expect(made!.alternatives.map(it => [it.id, it.verdict])).toEqual([["backward_scheduling", "unstable"]]);
        expect(made!.also!.flatMap(it => it.alternatives).map(it => [it.id, it.verdict])).toEqual([["backward_scheduling_2", "stable"]]);
        // it is in the list, so the result does not say that it is not made
        expect(not_made).toEqual([]);
        expect(events).toContainEqual(expect.objectContaining({ event: "not_made", id: "made-1", reason: expect.objectContaining({ code: "proven_not_stable", verdict: "unstable" }) }));
    }, 120_000);

    it("does not list a clock as stable that its calculation accepted and the simulator refuses, and lists the later ones", async () => {
        const config = await loadConfigFromFile(config_paths.LOGISTIC_SCIENCE_240);
        const verdicts = generateClockAlternatives(config, options).alternatives.map(it => [it.id, it.verdict]);
        expect(verdicts).toContainEqual(["backward_scheduling_3", "unstable"]);
        expect(verdicts).toContainEqual(["backward_scheduling_4", "unstable"]);
        expect(verdicts).toContainEqual(["backward_scheduling_5", "stable"]);
    }, 120_000);

    it("gives the reason where it makes no clock", async () => {
        const { alternatives, not_made } = generateClockAlternatives(await loadConfigFromFile(config_paths.UTILITY_SCIENCE_120), options);
        expect(alternatives.some(isIts)).toBe(false);
        expect(not_made).toContainEqual(expect.objectContaining({ id: "backward-scheduling",
            reason: "Backward Scheduling made no clock: in the calculation, no clock kept the output at the setpoint from every start and after every stop." }));
    }, 120_000);

    it("says that the calculation reached its limit", async () => {
        const config = await loadConfigFromFile(config_paths.IRON_PLATE_80_CAR_CHEST);
        expect(() => backwardSchedulingClocks(config, options, 1)).toThrow(expect.objectContaining({
            message: "Backward Scheduling made no clock: the calculation reached its limit before it found one.",
            reason: expect.objectContaining({ code: "walk_limit", limit_ticks: 1 }),
        }));
    });

    it("logs the refusal code, cause and inserter where no period gives whole hands", async () => {
        const base = withoutOutsideSupply(await loadConfigFromFile(config_paths.IRON_PLATE_80_CAR_CHEST));
        const sentence = "Backward Scheduling made no clock: no period gives whole hands for this build.";
        type EnableControl = NonNullable<NonNullable<Config["inserters"][number]["overrides"]>["enable_control"]>;
        const withFirst = (enable_control: EnableControl): Config => ({
            ...base,
            inserters: base.inserters.map((inserter, index) => index > 0 ? inserter : { ...inserter, overrides: { ...inserter.overrides, enable_control } }),
        });
        const cases: [Config, "own_control" | "calculation", string | null][] = [
            [withFirst({ mode: EnableControlMode.CONDITIONAL, rule_set: { operator: RuleOperator.AND, rules: [{ left: { type: ValueReferenceType.CONSTANT, value: 1 }, operator: ComparisonOperator.EQUAL, right: { type: ValueReferenceType.CONSTANT, value: 1 } }] } }), "own_control", "inserter:1"],
            [withFirst({ mode: EnableControlMode.CLOCKED, ranges: [{ start: 0, end: 0 }], window_cycle_ticks: 7 }), "own_control", "inserter:1"],
            [{ ...base, machines: [] }, "calculation", null],
        ];
        for (const [config, cause, inserter] of cases) {
            const not_made: { id: string; reason: string }[] = [], events: MakerLogEvent[] = [];
            const { run: made } = withMakerLog(event => events.push(event), () =>
                runAlternative(backwardSchedulingDefinition(config, options), config, quiet, undefined, undefined, undefined,
                    ({ id, reason }) => { not_made.push({ id, reason }); }, false));
            expect(made).toBeNull();
            expect(not_made).toEqual([{ id: "backward-scheduling", reason: sentence }]);
            expect(events).toContainEqual({ event: "not_made", id: "backward-scheduling", reason: { code: "no_whole_hand_period", cause, inserter } });
        }
    });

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
        expect(plan.tasks.filter(task => task.explored === true).map(task => task.id)).toEqual(["derived"]);
        expect(runClockAlternativeTask(config, plan.context, "derived", { ...options, explore_strategies: true })).not.toBeNull();

        const explore = generateClockAlternatives(config, { ...options, explore_strategies: true });
        const { explored, ...selection } = explore;
        expect(explored).toBeDefined();
        expect(explored!.best_index).not.toBeNull();
        expect(new Set(explored!.alternatives.map(it => it.strategy.id))).toEqual(new Set(["time_study_windows"]));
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
