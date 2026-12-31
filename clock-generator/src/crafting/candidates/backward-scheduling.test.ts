import { describe, expect, it } from "vitest";
import { EnableControlMode } from "../../common/enable-control-types";
import type { Config } from "../../config";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { Duration } from "../../data-types";
import { CircuitReplay } from "../clock/circuit-replay";
import { machineDrillInsights } from "../explain/insights";
import { quiet } from "../generate-blueprint-test-helpers";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";
import { backwardSchedulingClocks } from "./backward-scheduling";

const clocksOf = (config: Config) => backwardSchedulingClocks(withoutOutsideSupply(config), { logger: quiet });
const withForcedSwings = (config: Config, terminal_swing_count: number): Config => ({ ...config, overrides: { ...config.overrides, terminal_swing_count } });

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

    it("have a shorter blueprint with the same enabled ticks where their windows repeat", async () => {
        const made = clocksOf(await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240)).at(-1)!.run();
        expect(made.modulo_blueprint).toBeDefined();
        const enabled = enabledTicksOf(made.blueprint, made.schedule);
        expect(Object.values(enabled).some(ticks => ticks.length > 0 && ticks.length < made.simulation_duration.ticks)).toBe(true);
        expect(enabledTicksOf(made.modulo_blueprint!, made.modulo_schedule!)).toEqual(enabled);
    }, 120_000);
});
