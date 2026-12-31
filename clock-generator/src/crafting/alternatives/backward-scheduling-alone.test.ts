import { afterEach, describe, expect, it, vi } from "vitest";
import { ComparisonOperator, EnableControlMode, RuleOperator, ValueReferenceType } from "../../common/enable-control-types";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import type { Config } from "../../config";
import * as strategy from "../candidates/backward-scheduling";
import { quiet } from "../generate-blueprint-test-helpers";
import { eachRun } from "../search";
import { generateClockAlternatives } from "./alternatives";
import type { ClockAlternative } from "./alternatives-types";
import { isOfAnotherStrategy } from "../../../tests/crafting/backward-scheduling-test-helpers";
import { runBackwardSchedulingAlone } from "./backward-scheduling-alone";

vi.mock("../candidates/backward-scheduling", async importOriginal => {
    const actual = await importOriginal<typeof import("../candidates/backward-scheduling")>();
    return { ...actual, backwardSchedulingClocks: vi.fn(actual.backwardSchedulingClocks) };
});

const options = { logger: quiet, factorio_states: false, fuel_consumption_view: false };

function runAlone(config: Config) {
    const clocks: ClockAlternative[] = [];
    const reason = runBackwardSchedulingAlone(config, options, made => { clocks.push(...[...eachRun([made])].flatMap(it => it.alternatives)); });
    return { reason, clocks };
}

const factsOf = ({ id, verdict, ranking, assessment, result }: ClockAlternative) => ({ id, verdict, ranking, assessment, windows: result.clock_windows });

afterEach(() => { vi.mocked(strategy.backwardSchedulingClocks).mockClear(); });

describe("Backward Scheduling alone", () => {
    it("makes the same clocks before and after a generation, those that the generation lists", async () => {
        const config = await loadConfigFromFile(config_paths.IRON_PLATE_80_CAR_CHEST);
        const before = runAlone(config);
        const { alternatives } = generateClockAlternatives(config, options);
        const after = runAlone(config);

        expect(before.reason).toBeNull();
        expect(after.clocks.map(factsOf)).toEqual(before.clocks.map(factsOf));
        expect(before.clocks.map(it => [it.id, it.verdict])).toEqual(alternatives.filter(it => !isOfAnotherStrategy(it)).map(it => [it.id, it.verdict]));
    }, 240_000);

    it("reads the output wait of its clocks", async () => {
        const config = await loadConfigFromFile(config_paths.ELECTROMAGNETIC_SCIENCE_480);
        expect(runAlone(config).clocks.some(it => typeof it.judged_output_wait === "number")).toBe(true);
    }, 240_000);

    it("gives the strategy's own reason where it makes no clock", async () => {
        const config = await loadConfigFromFile(config_paths.UTILITY_SCIENCE_120);
        expect(runAlone(config)).toMatchObject({ clocks: [],
            reason: "Backward Scheduling made no clock: in the calculation, no clock kept the output at the setpoint from every start and after every stop." });
    }, 120_000);

    it("returns the refusal sentence where an inserter's own control does not fit", async () => {
        const base = await loadConfigFromFile(config_paths.IRON_PLATE_80_CAR_CHEST);
        const sentence = "Backward Scheduling made no clock: no period gives whole hands for this build.";
        type EnableControl = NonNullable<NonNullable<Config["inserters"][number]["overrides"]>["enable_control"]>;
        const withFirst = (enable_control: EnableControl): Config => ({
            ...base,
            inserters: base.inserters.map((inserter, index) => index > 0 ? inserter : { ...inserter, overrides: { ...inserter.overrides, enable_control } }),
        });
        expect(runAlone(withFirst({
            mode: EnableControlMode.CONDITIONAL,
            rule_set: { operator: RuleOperator.AND, rules: [{ left: { type: ValueReferenceType.CONSTANT, value: 1 }, operator: ComparisonOperator.EQUAL, right: { type: ValueReferenceType.CONSTANT, value: 1 } }] },
        }))).toEqual({ clocks: [], reason: sentence });
        expect(runAlone(withFirst({ mode: EnableControlMode.CLOCKED, ranges: [{ start: 0, end: 0 }], window_cycle_ticks: 7 }))).toEqual({ clocks: [], reason: sentence });
    });

    it("throws an error that is no refusal, from the calculation and from the making of a clock", async () => {
        const config = await loadConfigFromFile(config_paths.IRON_PLATE_80_CAR_CHEST);
        const clocks = vi.mocked(strategy.backwardSchedulingClocks);
        const broken = new TypeError("not a function");
        clocks.mockImplementationOnce(() => { throw broken; });
        expect(() => runAlone(config)).toThrow(broken);
        clocks.mockImplementationOnce(() => [{ window_cycle_ticks: 60, is_proven: true, run: () => { throw broken; } }]);
        expect(() => runAlone(config)).toThrow(broken);
        // a clock that the generator refuses is not made
        clocks.mockImplementationOnce(() => [{ window_cycle_ticks: 60, is_proven: true, run: () => { throw new Error("The clock is refused."); } }]);
        expect(runAlone(config)).toMatchObject({ clocks: [], reason: "The clock is refused." });
    });
});
