import zlib from "zlib";
import { describe, expect, it } from "vitest";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { encodeBlueprintFile } from "../blueprints/serde";
import { generateClockForConfig } from "../crafting/generate/generate-clock";
import { quiet } from "../crafting/generate-blueprint-test-helpers";
import { ClockSchedule } from "../crafting/installation";
import { clockOfBlueprintString, clockWindowCycleTicks } from "./factorio-harness-blueprint";
import { BlueprintGenerationResult } from "../crafting/plan/unclocked-run-types";

/**
 * The window cycle the harness cuts a recording into is read from the clock blueprint. The generated clock has two
 * conditions (the count under the window cycle, the lock off) and else outputs, and a constant combinator for the lock that
 * is no count step: every shape of it has to read as the window cycle it counts.
 */
describe("clockWindowCycleTicks on the clocks the generator makes, with the lock", () => {
    const entitiesOf = (blueprint: string) => JSON.parse(zlib.inflateSync(Buffer.from(blueprint.slice(1), "base64")).toString()).blueprint.entities as any[];

    it("reads a plain clock: the window cycle of the plan", async () => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
        const result = generateClockForConfig(config, { logger: quiet });
        const blueprint = encodeBlueprintFile({ blueprint: result.blueprint });
        const clock = entitiesOf(blueprint).find(entity => /^Clock for/.test(entity.player_description ?? ""));
        expect(clock.control_behavior.decider_conditions.conditions).toHaveLength(2);
        expect(clockWindowCycleTicks(blueprint)).toBe(result.simulation_duration.ticks);
    });

    it("reads a subtick clock: the whole ticks after which the fractional window cycle repeats", async () => {
        // iron bacteria: a window cycle of 1728/19 ticks, so the subtick clock of every clock of the build counts 1728
        const config = await loadConfigFromFile(config_paths.IRON_BACTERIA_380_CULTIVATION);
        const subtick = generateClockForConfig(config, { logger: quiet }).subtick!;
        expect(subtick.clock.window_cycle_ticks).toBe(1728);
        expect(clockWindowCycleTicks(encodeBlueprintFile({ blueprint: subtick.blueprint }))).toBe(1728);
    });

    it("reads a clock merged with its modulos and fuel clocks on signal-T: the count of the merged clock", async () => {
        const config = await loadConfigFromFile(config_paths.ROCKET_FUEL_60);
        const result = generateClockForConfig(config, { logger: quiet });
        const blueprint = encodeBlueprintFile({ blueprint: result.blueprint });
        const clock = entitiesOf(blueprint).find(entity => /^Clock for/.test(entity.player_description ?? ""));
        expect(clock.control_behavior.decider_conditions.conditions[0].first_signal.name).toBe("signal-T");
        const counted = clockWindowCycleTicks(blueprint)!;
        expect(counted).toBe(clock.control_behavior.decider_conditions.conditions[0].constant);
        expect(counted % result.simulation_duration.ticks).toBe(0);
        expect(counted).toBeGreaterThan(result.simulation_duration.ticks);
    });

    it("reads a subtick clock with fuel clocks of their own: the subtick count, not a fuel clock", async () => {
        const rocket_fuel = await loadConfigFromFile(config_paths.ROCKET_FUEL_60);
        const result = generateClockForConfig(
            { ...rocket_fuel, setpoint: { ...rocket_fuel.setpoint, items_per_second: 54 } },
            { logger: quiet, fuel_consumption_view: false },
        );
        const blueprint = encodeBlueprintFile({ blueprint: result.subtick!.blueprint });
        const fuel_clocks = entitiesOf(blueprint).filter(entity => (entity.player_description ?? "").includes("Fuel clock:"));
        expect(fuel_clocks.length).toBeGreaterThan(0);
        expect(clockWindowCycleTicks(blueprint)).toBe(result.subtick!.clock.window_cycle_ticks);
    });
});

/**
 * The harness wires a clock by the schedule the generator gives it, where it read the descriptions of the combinators
 * before: the two say the same of every blueprint of a result, plain, modulo and subtick.
 */
describe("the schedule of a generated clock", () => {
    const sorted = (schedule: ClockSchedule) => ({
        counted_ticks: Math.trunc(schedule.counted_ticks),
        inserter_combinators: schedule.inserter_combinators.map(it => ({ ...it, inserter_ids: it.inserter_ids.slice().sort((a, b) => a - b) })),
    });
    const exported = (result: BlueprintGenerationResult) => [
        { blueprint: result.blueprint, schedule: result.schedule },
        ...(result.modulo_blueprint ? [{ blueprint: result.modulo_blueprint, schedule: result.modulo_schedule! }] : []),
        ...(result.subtick ? [result.subtick] : []),
    ];

    it("is what the tags of its combinators say", async () => {
        const rocket_fuel = await loadConfigFromFile(config_paths.ROCKET_FUEL_60);
        const configs = [
            await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240),
            await loadConfigFromFile(config_paths.IRON_BACTERIA_380_CULTIVATION),
            rocket_fuel,
            { ...rocket_fuel, setpoint: { ...rocket_fuel.setpoint, items_per_second: 54 } },
        ];
        for (const config of configs) {
            const clocks = exported(generateClockForConfig(config, { logger: quiet, fuel_consumption_view: false }));
            for (const { blueprint, schedule } of clocks) {
                expect(schedule.inserter_combinators.length, blueprint.label).toBeGreaterThan(0);
                expect(sorted(schedule), blueprint.label).toEqual(clockOfBlueprintString(encodeBlueprintFile({ blueprint })).schedule);
            }
        }
    });
});
