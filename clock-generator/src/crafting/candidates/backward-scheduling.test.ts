import { afterEach, describe, expect, it, vi } from "vitest";
import { ComparisonOperator, EnableControlMode, RuleOperator, ValueReferenceType } from "../../common/enable-control-types";
import type { Config } from "../../config";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { Duration } from "../../data-types";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { backwardSchedulingDefinition } from "../alternatives/alternatives-definitions";
import { runAlternative } from "../alternatives/alternatives-plan";
import * as machineDrillWindowsMod from "../backward-scheduling/machine-drill-windows";
import { CircuitReplay } from "../clock/circuit-replay";
import { EntityRouteError } from "../clock/enable-control-router";
import { machineDrillInsights } from "../explain/insights";
import { quiet } from "../generate-blueprint-test-helpers";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";
import { CodedError } from "../run-log/maker-log";
import * as copiesVerdictMod from "../shared-lanes/copies-verdict";
import * as trialMod from "../trial/trial";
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

    it("clock a drill into a machine and a container without an always-on decider", async () => {
        const into_machine = clocksOf(await loadConfigFromFile(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT))[0].run();
        expect(drillDecidersOf(into_machine)).not.toEqual([]);
        const machine_open = into_machine.clock_windows["drill:1"].reduce((sum, { start, end }) => sum + end - start + 1, 0);
        expect(machine_open).toBeGreaterThan(0);
        expect(machine_open).toBeLessThan(into_machine.simulation_duration.ticks);
        expect(into_machine.always_on_reasons?.["drill:1"]).toBeUndefined();
        expect(textOf(into_machine)).toMatch(/Mines 64 in 1 enable window per 72-tick period/);

        const prod = clocksOf(await loadConfigFromFile(config_paths.PRODUCTION_SCIENCE_120_TWO_BELTS))[0].run();
        expect(drillDecidersOf(prod)).not.toEqual([]);
        const prod_open = prod.clock_windows["drill:1"].reduce((sum, { start, end }) => sum + end - start + 1, 0);
        expect(prod_open).toBeGreaterThan(0);
        expect(prod_open).toBeLessThan(prod.simulation_duration.ticks);
        expect(prod.always_on_reasons?.["drill:1"]).toBeUndefined();

        const into_car = clocksOf(await loadConfigFromFile(config_paths.IRON_PLATE_80_CAR_CHEST))[0].run();
        expect(drillDecidersOf(into_car)).not.toEqual([]);
        const open_ticks = into_car.clock_windows["drill:1"].reduce((sum, { start, end }) => sum + end - start + 1, 0);
        expect(open_ticks).toBeLessThan(into_car.simulation_duration.ticks);
    }, 120_000);

    it("keep Always on and Clocked settings on a drill into a machine", async () => {
        const base = await loadConfigFromFile(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT);
        const withDrillControl = (enable_control: NonNullable<NonNullable<Config["drills"]>["configs"][number]["overrides"]>["enable_control"]): Config => ({
            ...base,
            drills: { configs: base.drills!.configs.map(it => ({ ...it, overrides: { ...it.overrides, enable_control } })) },
        });

        const always = clocksOf(withDrillControl({ mode: EnableControlMode.ALWAYS }))[0].run();
        expect(drillDecidersOf(always)).toEqual([]);
        expect(always.always_on_reasons?.["drill:1"]).toEqual({ kind: "override" });
        expect(textOf(always)).toMatch(/not wired:.*drill 1/i);

        const clocked = clocksOf(withDrillControl({ mode: EnableControlMode.CLOCKED, window_cycle_ticks: 72, ranges: [{ start: 10, end: 14 }] }))[0].run();
        expect(drillDecidersOf(clocked)).not.toEqual([]);
        expect(clocked.clock_windows["drill:1"]).toEqual([{ start: 10, end: 14 }]);
        expect(clocked.always_on_reasons?.["drill:1"]).toBeUndefined();

        const full_clocked = clocksOf(withDrillControl({ mode: EnableControlMode.CLOCKED, window_cycle_ticks: 72, ranges: [{ start: 0, end: 71 }] }))[0].run();
        expect(drillDecidersOf(full_clocked)).toEqual([]);
        expect(full_clocked.always_on_reasons?.["drill:1"]).toEqual({ kind: "full-duty-cycle", window_cycle_ticks: 72 });
        expect(textOf(full_clocked)).toMatch(/Drill 1 stays always enabled: its enable windows would cover the whole period\./);

        const with_extra: Config = {
            ...base,
            drills: { configs: base.drills!.configs.map(it => ({ ...it, overrides: { ...it.overrides, extra_window_ticks: 70 } })) },
        };
        const ignored_extra = clocksOf(with_extra)[0].run();
        expect(drillDecidersOf(ignored_extra)).not.toEqual([]);
        expect(ignored_extra.clock_windows["drill:1"]).toEqual([{ start: 0, end: 1 }]);
    }, 120_000);

    it("leave a drill without a decider and explain why when its enable windows would cover the whole period", async () => {
        const base = await loadConfigFromFile(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT);
        const slow: Config = {
            ...base,
            drills: { configs: base.drills!.configs.map(it => ({ ...it, speed_bonus: 0, productivity: 10_700 })) },
        };
        const made = clocksOf(slow)[0].run();
        expect(drillDecidersOf(made)).toEqual([]);
        expect(made.always_on_reasons?.["drill:1"]).toEqual({ kind: "full-duty-cycle", window_cycle_ticks: made.simulation_duration.ticks });
        expect(textOf(made)).toMatch(/not wired:.*drill 1/i);
        expect(textOf(made)).toMatch(/Drill 1 stays always enabled: its enable windows would cover the whole period\./);
        expect(machineDrillInsights(made)[0]?.what).toBe("Drill 1 is always enabled: its enable windows would cover the whole 72-tick period.");
        expect(machineDrillInsights({
            simulation_duration: Duration.ofTicks(72),
            always_on_reasons: { "drill:1": { kind: "machine-drill", why: "fallback" } },
        })[0]?.what).toBe("Drill 1 is always enabled: the clock is not stable with its enable windows, nor with them a tick longer.");
        const conditional: Config = {
            ...base,
            drills: { configs: base.drills!.configs.map(it => ({
                ...it,
                overrides: {
                    ...it.overrides,
                    enable_control: {
                        mode: EnableControlMode.CONDITIONAL,
                        rule_set: { operator: "AND", rules: [{ left: { type: "CONSTANT", value: 1 }, operator: ">", right: { type: "CONSTANT", value: 0 } }] },
                    },
                },
            })) },
        };
        const conditional_windows = machineDrillWindowsMod.machineDrillWindows(conditional, {} as never, { total_duration_ticks: { toDecimal: () => 72 } } as never, new Map(), 72);
        expect(conditional_windows.left_open.get("drill:1")).toEqual({ kind: "machine-drill", why: "condition" });
        expect(machineDrillInsights({
            simulation_duration: Duration.ofTicks(72),
            always_on_reasons: { "drill:1": { kind: "machine-drill", why: "condition" } },
        })[0]?.what).toBe("Drill 1 is always enabled: it has its own condition, so this strategy gives it no enable windows.");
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

async function mixedDrillConfig(chest_mode?: typeof EnableControlMode.ALWAYS | typeof EnableControlMode.AUTO): Promise<Config> {
    const base = withoutOutsideSupply(await loadConfigFromFile(config_paths.IRON_PLATE_80_CAR_CHEST));
    const chest_drill = base.drills!.configs[0];
    const machine_drill = {
        ...chest_drill,
        id: 2,
        target: { type: "machine" as const, id: 2 },
        overrides: undefined,
    };
    const updated_chest = chest_mode === undefined ? chest_drill : {
        ...chest_drill,
        overrides: { ...chest_drill.overrides, enable_control: { mode: chest_mode } },
    };
    const second_input = base.inserters.findIndex(it => it.source.type === "chest" && it.sink.type === "machine" && it.sink.id === 2);
    return {
        ...base,
        drills: { configs: [updated_chest, machine_drill] },
        inserters: base.inserters.filter((_, idx) => idx !== second_input),
    };
}

describe("machine-drill fallback through runAlternative", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("falls back to always enabled when planned drill windows fail start dependence", async () => {
        const base = withoutOutsideSupply(await loadConfigFromFile(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT));
        const config: Config = { ...base, overrides: { ...base.overrides, check_start_dependence: true } };
        vi.spyOn(trialMod, "startDependenceVerdictOf").mockImplementation((_cfg, result) => {
            const has_drill_window = result.clock_windows["drill:1"] !== undefined;
            return {
                verdict: has_drill_window ? "start-dependent" : "stable",
                expected_output_items: result.stability_check.expected_output_items,
                starts: [
                    { id: "cold", label: "cold", reaches_target: true, output_items_per_window_cycle: result.stability_check.expected_output_items, cycle: null, off_bins: null, span_items: null, long_run_keeps_up: true },
                    { id: "cold+30", label: "cold+30", reaches_target: !has_drill_window, output_items_per_window_cycle: has_drill_window ? 0 : result.stability_check.expected_output_items, cycle: null, off_bins: null, span_items: null, long_run_keeps_up: !has_drill_window },
                ],
            };
        });
        const def = backwardSchedulingDefinition(config, { logger: quiet }).clocks!()[0];
        const alt = runAlternative(def, config, quiet).run?.alternatives[0];
        expect(alt?.verdict).toBe("stable");
        expect(drillDecidersOf(alt!.result)).toEqual([]);
        expect(alt!.result.clock_windows["drill:1"]).toBeUndefined();
        expect(alt!.result.always_on_reasons?.["drill:1"]).toMatchObject({ kind: "machine-drill", why: "fallback" });
        expect(textOf(alt!.result)).toMatch(/starting state/);
        expect(alt!.insights.find(it => it.id === "machine-drill-windows")?.what).toMatch(/starting state/);
    }, 120_000);

    it("falls back to always enabled when planned drill windows fail the shared-lane copies check", async () => {
        const config = withoutOutsideSupply(await loadConfigFromFile(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT));
        const real = copiesVerdictMod.verdictWithCopies;
        vi.spyOn(copiesVerdictMod, "verdictWithCopies").mockImplementation((clock, ...rest) => {
            const has_drill_window = clock.windows["drill:1"] !== undefined;
            if (!has_drill_window) return real(clock, ...rest);
            return {
                lane_check: {
                    losses: [{
                        inserter_id: 1,
                        belt_id: 1,
                        lane: 1,
                        copy: 2,
                        window_cycle_ticks: 72,
                        dropped_swings: 1,
                        period_swings: 4,
                    }] as never,
                    judgement: null,
                },
                copies_trial: null,
                holds: false,
                judgedConfig: () => ({ config_hash: "mock", windows_hash: "mock" } as never),
            };
        });
        const def = backwardSchedulingDefinition(config, { logger: quiet }).clocks!()[0];
        const alt = runAlternative(def, config, quiet).run?.alternatives[0];
        expect(alt?.verdict).toBe("stable");
        expect(drillDecidersOf(alt!.result)).toEqual([]);
        expect(alt!.result.clock_windows["drill:1"]).toBeUndefined();
        expect(alt!.result.always_on_reasons?.["drill:1"]).toMatchObject({ kind: "machine-drill", why: "fallback" });
        expect(textOf(alt!.result)).toMatch(/shared lane/);
        expect(alt!.insights.find(it => it.id === "machine-drill-windows")?.what).toMatch(/shared lane/);
    }, 120_000);

    it("tries the next fallback when an attempt throws, without hiding internal errors", async () => {
        const config = withoutOutsideSupply(await loadConfigFromFile(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT));
        const real = machineDrillWindowsMod.machineDrillWindows;
        vi.spyOn(machineDrillWindowsMod, "machineDrillWindows").mockImplementation((...args) => {
            if (args[5] === 0) throw new Error("drill window attempt 0 failed");
            if (args[5] === 1) throw new Error("drill window attempt 1 failed");
            return real(...args);
        });
        const def = backwardSchedulingDefinition(config, { logger: quiet }).clocks!()[0];
        const alt = runAlternative(def, config, quiet).run?.alternatives[0];
        expect(alt?.verdict).toBe("stable");
        expect(drillDecidersOf(alt!.result)).toEqual([]);
        expect(alt!.result.always_on_reasons?.["drill:1"]).toMatchObject({ kind: "machine-drill", why: "fallback" });
        expect(textOf(alt!.result)).toMatch(/failed/);

        vi.spyOn(machineDrillWindowsMod, "machineDrillWindows").mockImplementation(() => {
            throw new EntityRouteError("intentional internal error");
        });
        expect(() => runAlternative(def, config, quiet)).toThrow(EntityRouteError);
    }, 120_000);

    it("keeps container drill retries when the machine drill falls back to always enabled", async () => {
        const config = await mixedDrillConfig();
        const real = trialMod.disturbanceTrialVerdictOf;
        vi.spyOn(trialMod, "disturbanceTrialVerdictOf").mockImplementation((cfg, result, logger, report) => {
            const chest_open = result.clock_windows["drill:1"]?.reduce((s, r) => s + r.end - r.start + 1, 0) ?? null;
            const machine_has_window = result.clock_windows["drill:2"] !== undefined;
            if (machine_has_window || chest_open === 1) {
                return { disturbance_trial: { survives: false, window_cycle_ticks: result.simulation_duration.ticks, expected_output_items: result.stability_check.expected_output_items, losses: [], broken_by: ["injected"], recovered_after_window_cycles: null } as never };
            }
            return real(cfg, result, logger, report);
        });
        const def = backwardSchedulingDefinition(config, { logger: quiet }).clocks!()[0];
        const alt = runAlternative(def, config, quiet).run?.alternatives[0];
        expect(alt?.verdict).toBe("stable");
        expect(alt?.result.clock_windows["drill:2"]).toBeUndefined();
        const chest_open = alt?.result.clock_windows["drill:1"]?.reduce((s, r) => s + r.end - r.start + 1, 0);
        expect(chest_open).toBe(2);
        expect(alt?.result.always_on_reasons?.["drill:2"]).toMatchObject({ kind: "machine-drill", why: "fallback" });
    }, 120_000);

    it("tries fallbacks when the recovery trial throws an ordinary error with machine drill windows", async () => {
        const config = withoutOutsideSupply(await loadConfigFromFile(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT));
        const real = trialMod.disturbanceTrialVerdictOf;
        vi.spyOn(trialMod, "disturbanceTrialVerdictOf").mockImplementation((cfg, result, logger, report) => {
            if (result.clock_windows["drill:1"] !== undefined) {
                throw new Error("recovery trial crashed with drill windows");
            }
            return real(cfg, result, logger, report);
        });
        const def = backwardSchedulingDefinition(config, { logger: quiet }).clocks!()[0];
        const alt = runAlternative(def, config, quiet).run?.alternatives[0];
        expect(alt?.verdict).toBe("stable");
        expect(alt?.result.clock_windows["drill:1"]).toBeUndefined();
        expect(alt?.result.always_on_reasons?.["drill:1"]).toMatchObject({ kind: "machine-drill", why: "fallback" });
        expect(textOf(alt!.result)).toMatch(/failed/);
    }, 120_000);

    it("keeps a configured Always on container drill reason when the machine drill retries", async () => {
        const config = await mixedDrillConfig(EnableControlMode.ALWAYS);
        const real = machineDrillWindowsMod.machineDrillWindows;
        vi.spyOn(machineDrillWindowsMod, "machineDrillWindows").mockImplementation((...args) => {
            if (args[5] === 0) throw new Error("drill window attempt 0 failed");
            return real(...args);
        });
        const def = backwardSchedulingDefinition(config, { logger: quiet }).clocks!()[0];
        const alt = runAlternative(def, config, quiet).run?.alternatives[0];
        expect(alt?.verdict).toBe("stable");
        expect(alt?.result.always_on_reasons?.["drill:1"]).toEqual({ kind: "override" });
        expect(alt?.result.chest_drills?.find(it => it.drill_id === 1)?.always_enabled_because).toEqual({ kind: "config" });
    }, 120_000);

    it("does not abort generation when onLaneCheck throws during replay", async () => {
        const config = withoutOutsideSupply(await loadConfigFromFile(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT));
        const errors: string[] = [];
        const logger = { ...quiet, error: (...messages: unknown[]) => { errors.push(String(messages[0])); } };
        const result = generateClockAlternatives(config, { logger, onLaneCheck: () => { throw new Error("observer failed"); } });
        const bs = result.alternatives.filter(it => it.strategy.id === "backward_scheduling");
        expect(bs.length).toBeGreaterThan(0);
        expect(bs.every(it => it.verdict === "stable")).toBe(true);
        expect(errors.some(message => message.includes("observer failed"))).toBe(true);
    }, 120_000);

    it("examines and confirms a winning retry once under Find without leaving open previews", async () => {
        const config = withoutOutsideSupply(await loadConfigFromFile(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT));
        const real = trialMod.disturbanceTrialVerdictOf;
        vi.spyOn(trialMod, "disturbanceTrialVerdictOf").mockImplementation((cfg, result, logger, report) => {
            const drill = result.clock_windows["drill:1"];
            const is_retry_window = drill?.length === 1 && drill[0].start === 0 && drill[0].end === 2;
            if (!is_retry_window) {
                return { disturbance_trial: { survives: false, window_cycle_ticks: result.simulation_duration.ticks, expected_output_items: result.stability_check.expected_output_items, losses: [], broken_by: ["injected"], recovered_after_window_cycles: null } as never };
            }
            return real(cfg, result, logger, report);
        });
        const previews: Array<{ type: string; id: { attempt: number } }> = [];
        const examined: Array<{ id: string; qualifies: boolean }> = [];
        const confirmed: Array<{ clock: string }> = [];
        const generated = generateClockAlternatives(config, {
            logger: quiet,
            search_stage: "find",
            find_preview: {
                run: "test",
                onPreview: event => { previews.push(event); },
                onExamined: event => { examined.push(event); },
                onConfirmed: event => { confirmed.push(event); },
            },
        });
        const bs = generated.alternatives.filter(it => it.id.startsWith("backward_scheduling"));
        expect(bs.every(it => it.verdict === "stable")).toBe(true);
        const bs_examined = examined.filter(it => it.id === "backward_scheduling");
        expect(bs_examined).toHaveLength(1);
        expect(bs_examined[0].qualifies).toBe(true);
        expect(confirmed.filter(it => it.clock === "backward_scheduling")).toHaveLength(1);
        const open_attempts = new Set<number>();
        for (const event of previews) {
            if (event.type === "issued") open_attempts.add(event.id.attempt);
            else open_attempts.delete(event.id.attempt);
        }
        expect([...open_attempts]).toEqual([]);
    }, 120_000);
});
