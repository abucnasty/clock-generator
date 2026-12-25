import { expect, it } from "vitest";
import type { Config } from "../../src/config";
import { feasibilityOf, graphOf } from "../../src/crafting/plan/feasibility/assert-feasible";
import { generateClockWithSwingBackoff } from "../../src/crafting/generate/generate-clock";
import { ClockWindowCycleLimitError } from "../../src/crafting/plan/clock-window-cycle-limit";
import { corePrepare } from "../../src/crafting/plan/core-check";
import { plannedOutputCycleOf, transferPlanOf } from "../../src/crafting/plan/unclocked-run-helpers";
import { runBuild } from "../../src/crafting/plan/unclocked-run-build";
import { validateConfig } from "../../src/crafting/plan/validate-config";
import { planBuild } from "../../src/crafting/plan/allocation";
import { createEntityRegistryFromConfig } from "../../src/crafting/sequence/config-registry";
import { OutputCyclePlan } from "../../src/crafting/sequence/cycle/output-cycle";
import { wholeSwingWindowCyclesBelow } from "../../src/crafting/generate/whole-swing-window-cycles";
import { fraction } from "../../src/data-types/fraction";
import { gearSetpoint } from "../configs/fractional-setpoint";

const quiet = { log() {}, warn() {}, error() {}, debug() {} };

function unlikeGearMachines(): Config {
    const config = gearSetpoint({ numerator: 1, denominator: 2500 });
    const [input, output] = config.inserters;
    return {
        ...config,
        overrides: undefined,
        machines: [config.machines[0], { ...config.machines[0], id: 2, crafting_speed: 3 }],
        inserters: [input, output, { ...input, id: 3, sink: { type: "machine", id: 2 } },
            { ...output, id: 4, source: { type: "machine", id: 2 } }],
    };
}

function plannedPeriod(config: Config): number {
    const registry = createEntityRegistryFromConfig(config);
    const prepared = corePrepare(config, false);
    const { output_cycle_plan } = plannedOutputCycleOf(config, registry, new Map(prepared.crafts), quiet);
    const { recipe_lcm } = transferPlanOf(config, output_cycle_plan, registry);
    return OutputCyclePlan.ticksOfCycles(output_cycle_plan, recipe_lcm);
}

function durationRefusal(config: Config): ClockWindowCycleLimitError {
    try { runBuild(config, { logger: quiet }); }
    catch (error) {
        if (error instanceof ClockWindowCycleLimitError) return error;
        throw error;
    }
    throw new Error("Expected a window-cycle duration refusal");
}

it("preserves the TypeScript plan's first period for the duration check", () => {
    expect(plannedPeriod(unlikeGearMachines())).toBe(3_300_000);
});

it("backs off an unforced unequal-speed build whose first period reaches the simulation ceiling", () => {
    const config = unlikeGearMachines();
    const refusal = durationRefusal(config);
    expect(refusal.rejection).toMatchObject({ terminal_swing_count: 11, window_cycle_ticks: 3_300_000 });
    const rows = [...wholeSwingWindowCyclesBelow(refusal.arithmetic!, 500_000)];
    expect(rows.at(-1)).toMatchObject({ terminal_swing_count: 1, window_cycle_ticks: 300_000 });

    const result = generateClockWithSwingBackoff(config, { logger: quiet });
    expect(result.used_terminal_swing_count).toBe(1);
    expect(result.simulation_duration.ticks).toBe(300_000);
    expect(Object.keys(result.clock_windows).length).toBeGreaterThan(0);
    expect(result.swing_backoff_report?.window_cycle_limit_pruning?.rejections[0]).toEqual(refusal.rejection);
}, 120_000);

it("requires a feasible allocation when a run supplies a shorter observation period", () => {
    const config = unlikeGearMachines();
    expect(() => runBuild(config, { logger: quiet, window_cycle_ticks: 300_000 })).toThrow(ClockWindowCycleLimitError);
});

function withThreeTakers(rate: { numerator: number; denominator: number }): Config {
    const config = unlikeGearMachines();
    const first_taker = config.inserters[3];
    return {
        ...config,
        setpoint: { ...config.setpoint, items_per_second: rate },
        inserters: [...config.inserters, { ...first_taker, id: 5 }, { ...first_taker, id: 6 }],
    };
}

it("lists a genuine share refusal between a duration rejection and the usable count", () => {
    const config = withThreeTakers({ numerator: 9, denominator: 1225 });
    const refusal = durationRefusal(config);
    expect(refusal.rejection).toMatchObject({ terminal_swing_count: 11, window_cycle_ticks: 539_000 });
    expect(() => runBuild({ ...config, overrides: { ...config.overrides, terminal_swing_count: 10 } }, { logger: quiet }))
        .toThrow(expect.objectContaining({ reason: { code: "output_share_limit", hands_required: "60", window_cycle_ticks: 490_000 } }));

    const { facts, graph } = graphOf(config)!;
    const registry = createEntityRegistryFromConfig(config);
    const plan = planBuild(facts, graph, feasibilityOf(facts, graph), { config, registry, maxSwings: () => fraction(11) });
    expect(plan.composition).toMatchObject({ swings: 9, main_window_cycle: { ticks: 147_000 } });
    expect(plan.groups.flatMap(group => group.window_cycles)).toContainEqual(expect.objectContaining({
        swings: 10, pruned: { rule: "cycle-refused", terms: { reason: expect.stringMatching(/Output shares cannot fit 60 hands/) } },
    }));

    const result = generateClockWithSwingBackoff(config, { logger: quiet });
    expect(result.used_terminal_swing_count).toBe(9);
    expect(result.simulation_duration.ticks).toBe(147_000);
    expect(Object.keys(result.clock_windows).length).toBeGreaterThan(0);
}, 120_000);

it("lowers an automatic first count that cannot allocate hands within the period limit", () => {
    const config = withThreeTakers({ numerator: 1, denominator: 125 });
    const failure = expect.objectContaining({ reason: { code: "output_share_limit", hands_required: "66", window_cycle_ticks: 495_000 } });
    expect(() => runBuild(config, { logger: quiet })).toThrow(failure);
    expect(() => generateClockWithSwingBackoff({ ...config, overrides: { ...config.overrides, terminal_swing_count: 11 } }, { logger: quiet }))
        .toThrow(failure);
    const result = generateClockWithSwingBackoff(config, { logger: quiet });
    expect(result.used_terminal_swing_count).toBe(9);
    expect(result.simulation_duration.ticks).toBe(135_000);
}, 120_000);

// Every item counts for the window cycle, so the gear makes inserter 2 move 3 hands a cycle: the primitive refuses before shares.
it("keeps period backoff available when the primitive grouped count is inapplicable", () => {
    const config = withThreeTakers({ numerator: 9, denominator: 1225 });
    const result = generateClockWithSwingBackoff(config, { logger: quiet, verify_as_built: true });
    expect(result.swing_backoff_report).toMatchObject({
        initial_terminal_swing_count: 9,
        primitive_grouped_attempt: { outcome: "inapplicable", reason: expect.stringMatching(/moves 3 hands each window cycle, not one/) },
    });
    expect([result.used_terminal_swing_count, result.simulation_duration.ticks]).toEqual([9, 147_000]);
}, 120_000);

it("validates at a usable count when the automatic first allocation is refused", () => {
    const config = withThreeTakers({ numerator: 1, denominator: 125 });
    expect(validateConfig(config)).toMatchObject({ output_swings_per_cycle: 9, window_cycle_ticks: 135_000 });
});
