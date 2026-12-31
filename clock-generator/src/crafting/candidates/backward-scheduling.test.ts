import { describe, expect, it } from "vitest";
import { ComparisonOperator, EnableControlMode, RuleOperator, ValueReferenceType } from "../../common/enable-control-types";
import type { Config } from "../../config";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { CircuitReplay } from "../clock/circuit-replay";
import { quiet } from "../generate-blueprint-test-helpers";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";
import { CodedError } from "../run-log/maker-log";
import { backwardSchedulingClocks } from "./backward-scheduling";

type EnableControl = NonNullable<NonNullable<Config["inserters"][number]["overrides"]>["enable_control"]>;

const clocksOf = (config: Config) => backwardSchedulingClocks(withoutOutsideSupply(config), { logger: quiet });
const withForcedSwings = (config: Config, terminal_swing_count: number): Config => ({ ...config, overrides: { ...config.overrides, terminal_swing_count } });
const withFirstControl = (config: Config, enable_control: EnableControl): Config => ({
    ...config,
    inserters: config.inserters.map((inserter, index) => index > 0 ? inserter : {
        ...inserter,
        overrides: { ...inserter.overrides, enable_control },
    }),
});
const CONDITIONAL_CONTROL: EnableControl = {
    mode: EnableControlMode.CONDITIONAL,
    rule_set: {
        operator: RuleOperator.AND,
        rules: [{
            left: { type: ValueReferenceType.CONSTANT, value: 1 },
            operator: ComparisonOperator.EQUAL,
            right: { type: ValueReferenceType.CONSTANT, value: 1 },
        }],
    },
};

const drillDecidersOf = ({ blueprint }: BlueprintGenerationResult) =>
    blueprint.entities.flatMap(it => it.tags?.clock_generator.drills ?? []);
const textOf = ({ blueprint }: BlueprintGenerationResult) => blueprint.entities.map(it => it.player_description ?? "").join("\n");

/** The ticks of one period in which the exported circuit enables each inserter, read from the wires of the blueprint once the counter runs */
function enabledTicksOf(blueprint: BlueprintGenerationResult["blueprint"], schedule: BlueprintGenerationResult["schedule"]) {
    const replay = new CircuitReplay(blueprint), period = schedule.counted_ticks;
    const enabled = new Map(schedule.inserter_combinators.flatMap(group => group.inserter_ids.map(id => [id, [] as number[]])));
    for (let tick = 0; tick < 3 * period; tick++) {
        replay.step();
        if (tick < 2 * period) continue;
        for (const { entity_number, inserter_ids } of schedule.inserter_combinators) {
            if ([...replay.output(entity_number).values()].some(count => count > 0)) inserter_ids.forEach(id => enabled.get(id)!.push(tick - 2 * period));
        }
    }
    return Object.fromEntries(enabled);
}

describe("the clocks of Backward Scheduling", () => {
    it("have the fuel inserters follow the measured burn", async () => {
        const made = clocksOf(await loadConfigFromFile(config_paths.ROCKET_FUEL_60))[0].run();
        expect(made.fuel_consumption_view).toBeDefined();
        // from the calculated burn, before it was measured, the periods are 176, 220, 176 and 32 ticks
        expect(Object.values(made.unplanned_inserter_clocks!).map(it => it.modulus)).toEqual([192, 224, 192, 32]);
    }, 120_000);

    it("have no decider for a drill that is always enabled, and say so", async () => {
        const into_machine = clocksOf(await loadConfigFromFile(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT))[0].run();
        expect(drillDecidersOf(into_machine)).toEqual([]);
        expect(textOf(into_machine)).toMatch(/not wired:.*drill 1/i);

        const into_car = clocksOf(await loadConfigFromFile(config_paths.IRON_PLATE_80_CAR_CHEST))[0].run();
        expect(drillDecidersOf(into_car)).not.toEqual([]);
        const open_ticks = into_car.clock_windows["drill:1"].reduce((sum, { start, end }) => sum + end - start + 1, 0);
        expect(open_ticks).toBeLessThan(into_car.simulation_duration.ticks);
    }, 120_000);

    it("keep a forced single output swing, also in a clock of several whole-hand periods", async () => {
        const clocks = clocksOf(withForcedSwings(await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240), 1));
        expect(new Set(clocks.map(it => it.window_cycle_ticks)).size).toBeGreaterThan(1);
        expect(clocks.map(it => it.run().used_terminal_swing_count)).toEqual(clocks.map(() => 1));
    }, 120_000);

    it("are not made where the forced swings in a row cannot be kept", async () => {
        const automation = withForcedSwings(await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240), 2);
        expect(() => clocksOf(automation)).toThrow(expect.objectContaining({
            message: "Backward Scheduling made no clock: it plans one output swing at a time, and Force Output Swings is set to 2.",
            reason: { code: "forced_swing_count", terminal_swing_count: 2 },
        }));
        const voider = withForcedSwings(await loadConfigFromFile(config_paths.IRON_ORE_VOIDER_400_EXACT_SPEED), 1);
        expect(() => clocksOf(voider)).toThrow("Backward Scheduling made no clock: it chooses the input swings in a row itself, and Force Input Swings is set to 1.");
    });

    it("are not made where an inserter's own control does not fit or the calculation throws", async () => {
        const base = await loadConfigFromFile(config_paths.IRON_PLATE_80_CAR_CHEST);
        const sentence = "Backward Scheduling made no clock: no period gives whole hands for this build.";
        const check = (config: Config, cause_kind: "own_control" | "calculation", inserter: string | null, cause_message: string) => {
            let caught: unknown;
            try {
                clocksOf(config);
            } catch (error) {
                caught = error;
            }
            expect(caught).toBeInstanceOf(CodedError);
            const coded = caught as CodedError;
            expect(coded.message).toBe(sentence);
            expect(coded.reason).toEqual({ code: "no_whole_hand_period", cause: cause_kind, inserter });
            expect(coded.cause).toBeInstanceOf(Error);
            expect((coded.cause as Error).message).toBe(cause_message);
        };
        check(withFirstControl(base, CONDITIONAL_CONTROL), "own_control", "inserter:1", "inserter:1 is CONDITIONAL");
        check(withFirstControl(base, { mode: EnableControlMode.CLOCKED, ranges: [{ start: 0, end: 0 }], window_cycle_ticks: 7 }),
            "own_control", "inserter:1", "inserter:1 is CLOCKED on 7 ticks, which does not divide 72");
        check(withFirstControl(base, { mode: EnableControlMode.CLOCKED, ranges: [{ start: 0, end: 0 }] }),
            "own_control", "inserter:1", "inserter:1 is CLOCKED on no stated ticks, which does not divide 72");
        check({ ...base, machines: [] }, "calculation", null, "Entity with ID machine:1 does not exist");
    });

    it("have a shorter blueprint with the same enabled ticks where their windows repeat", async () => {
        const made = clocksOf(await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240)).at(-1)!.run();
        expect(made.modulo_blueprint).toBeDefined();
        const enabled = enabledTicksOf(made.blueprint, made.schedule);
        expect(Object.values(enabled).some(ticks => ticks.length > 0 && ticks.length < made.simulation_duration.ticks)).toBe(true);
        expect(enabledTicksOf(made.modulo_blueprint!, made.modulo_schedule!)).toEqual(enabled);
    }, 120_000);
});
