import { withPlanningPeriod, type PlanningConfig, type PlanningOverrides } from "../config/planning-period";
import { itemRef } from "../data/item-ref";
import { openNativeSession } from "../core-node";
import { expect, test, vi } from "vitest";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { ConfigSchema, type Config } from "../config";
import { generateClockAlternatives } from "./alternatives";
import { planClockAlternatives, runClockAlternativeTask } from "./alternatives-plan";
import { type ClockAlternative } from "./alternatives-types";
import { gearSetpoint } from "../../tests/configs/fractional-setpoint";
import { plannedTerminalSwingCount, plannedWithFractionalSwings } from "./sequence/cycle/output-cycle";
import type { GenerateClockOptions } from "./plan/unclocked-run-types";
import { AS_BUILT_START_PHASES, FULL_CHECK_START_PHASES, withExportedWiring } from "./trial-core";
import { disturbanceTrialOf } from "./trial-long-run";

const quiet = { log() {}, warn() {}, error() {}, debug() {} };

function twin(arms: number[], items_per_second = 2, cable_hand = 6, output_hand = 16): Config {
    const deadEnd = (name: string) => ({ ingredient: itemRef(name), stack_size: 4, lane_end: { kind: "dead_end" } });
    const belt = (id: number, item: string) => ({ id, type: "turbo-transport-belt", lanes: [deadEnd(item), deadEnd(item)] });
    const pickup = (id: number) => ({ type: "belt", id, near_lane: 1, pickup_length: 1, pickup_layout: "side-straight" });
    const chest = (id: number) => ({ type: "chest", id });
    const machine = { type: "machine", id: 1 };
    return ConfigSchema.parse({
        setpoint: { item: { name: "electronic-circuit", quality: "normal" }, items_per_second, copies: 1 },
        machines: [{ id: 1, recipe: { name: "electronic-circuit", quality: 'normal' as const }, prototype: "assembling-machine-3", crafting_speed: 1.25, productivity: 0 }],
        belts: [belt(1, "iron-plate"), belt(2, "copper-plate")],
        inserters: [
            { id: 1, source: pickup(1), sink: chest(1), quality: "legendary", stack_size: 16, filters: [{ name: "iron-plate", quality: "normal" }] },
            { id: 2, source: chest(1), sink: machine, quality: "legendary", stack_size: 16 },
            { id: 3, source: chest(2), sink: machine, quality: "legendary", stack_size: cable_hand, filters: [{ name: "copper-cable", quality: "normal" }] },
            { id: 4, source: machine, sink: chest(3), quality: "legendary", stack_size: output_hand, filters: [{ name: "electronic-circuit", quality: "normal" }] },
            ...arms.map(id => ({ id, source: pickup(2), sink: machine, quality: "normal", stack_size: 16, filters: [{ name: "iron-plate", quality: "normal" }] })),
        ].map(inserter => ({ ...inserter, prototype: "stack-inserter" })),
        chests: [
            { id: 1, type: "infinity-chest", item_filter: [] },
            { id: 2, type: "infinity-chest", item_filter: [{ item_name: { name: "copper-cable", quality: "normal" }, request_count: 192 }] },
            { id: 3, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
        ],
    });
}

const twins = [
    { name: "twin-m1", arms: [5], lcm: 2, period: 960, output: 32, pinnedWakeups: 240, ceiling: 270.3, explicitStartPhases: null },
    // The explicit three-cycle clock is tightened and confirmed on the full set of starts.
    { name: "twin-m3", arms: [5, 6], lcm: 3, period: 1440, output: 48, pinnedWakeups: 427.5, ceiling: 472.8, explicitStartPhases: FULL_CHECK_START_PHASES },
];

function expectClockToHold(config: Config, clock: ClockAlternative, period: number, output: number, start_phases: number | null = AS_BUILT_START_PHASES): void {
    const { result } = clock;
    expect(result.simulation_duration.ticks).toBe(period);
    expect(result.stability_check).toMatchObject({
        expected_output_items: output,
        as_built: { actual_output_items: output, holds: true, ...(start_phases === null ? {} : { start_phases_checked: start_phases }) },
    });
    expect(result.stability_check.as_built?.failed_start_offset).toBeUndefined();
    expect(clock.verdict).toBe("stable");
    expect(clock.assessment.items_per_second).toBe(2);

    const planned = { ...config, overrides: { ...config.overrides, terminal_swing_count: plannedTerminalSwingCount(result.output_cycle_plan), lcm: result.used_lcm } };
    const report = disturbanceTrialOf(withExportedWiring(planned, result), result.clock_windows, period, output, quiet);
    expect(report.undisturbed).toMatchObject({ loss: { kind: "none" }, recovers: true });
    expect(report.not_tried).toEqual([]);
    expect(report.losses).toEqual(expect.arrayContaining([
        expect.objectContaining({ loss: { kind: "supply", item: { name: "iron-plate", quality: "normal" } }, recovers: true, expected_per_bin: output }),
        expect.objectContaining({ loss: { kind: "supply", item: { name: "copper-cable", quality: "normal" } }, recovers: true, expected_per_bin: output }),
        expect.objectContaining({ loss: { kind: "output", item: { name: "electronic-circuit", quality: "normal" } }, recovers: true, expected_per_bin: output }),
    ]));
}

function expectRepeat(clock: ClockAlternative | undefined, lcm: number): asserts clock is ClockAlternative {
    expect(clock, `missing one-swing Takt Batches clock at LCM ${lcm}`).toBeDefined();
    expect(clock?.strategy.id).toBe("takt_batches");
    expect(clock?.result).toMatchObject({ computed_lcm: 1, used_lcm: lcm, used_terminal_swing_count: 1 });
    expect(plannedTerminalSwingCount(clock!.result.output_cycle_plan)).toBe(1);
}

test.each(twins)("recovers the original repeat with an explicit LCM on $name", ({ arms, lcm, period, output, pinnedWakeups, explicitStartPhases }) => {
    const config = withPlanningPeriod(twin(arms), lcm);
    const { alternatives, selected_index } = generateClockAlternatives(config, { logger: quiet });
    const control = alternatives[selected_index];
    expectRepeat(control, lcm);
    expectClockToHold(config, control, period, output, explicitStartPhases);
    expect(Math.round(control.assessment.wake_ups_per_minute! * 10) / 10).toBe(pinnedWakeups);
});

// The period travels on the planner's copy of the config: two periods of one build in one native session give the clocks
// each gives in a fresh session (the core keeps its prepared plans apart by the config text, the run memo by its key).
test("makes the same clocks for two periods of one build in one session as in fresh sessions", () => {
    const clockOf = (lcm: number) => {
        const { alternatives, selected_index } = generateClockAlternatives(withPlanningPeriod(twin([5]), lcm), { logger: quiet });
        const { id, result, assessment } = alternatives[selected_index];
        return JSON.stringify({ id, used_lcm: result.used_lcm, ticks: result.simulation_duration.ticks, windows: result.clock_windows,
            wake_ups: assessment.wake_ups_per_minute });
    };
    const fresh = (lcm: number) => {
        const close = openNativeSession();
        try { return clockOf(lcm); } finally { close(); }
    };
    const [two, three] = [fresh(2), fresh(3)];
    expect(two).not.toBe(three);
    const close = openNativeSession();
    try {
        expect([clockOf(2), clockOf(3), clockOf(2)]).toEqual([two, three, two]);
    } finally {
        close();
    }
});

test.each(twins)("automatically offers and selects a repeat on $name", ({ arms, lcm, period, output, ceiling }) => {
    const config = twin(arms);
    const { alternatives, selected_index } = generateClockAlternatives(config, { logger: quiet });
    const witness = alternatives.find(({ result, strategy }) => strategy.id === "takt_batches"
        && result.used_lcm === lcm && plannedTerminalSwingCount(result.output_cycle_plan) === 1);
    expectRepeat(witness, lcm);
    expectClockToHold(config, witness, period, output);
    const witness_cost = witness.assessment.wake_ups_per_minute!;
    expect(Number.isFinite(witness_cost)).toBe(true);
    expect(Math.round(witness_cost * 10) / 10).toBeLessThanOrEqual(ceiling);

    const selected = alternatives[selected_index];
    if (selected !== witness) {
        expect(selected.assessment.wake_ups_per_minute).toBeLessThan(witness_cost);
        const selected_period = selected.result.simulation_duration.ticks;
        expectClockToHold(config, selected, selected_period, selected_period * 2 / 60, null);
    }

    const { context, primary, tasks } = planClockAlternatives(config, { logger: quiet });
    expect(tasks.filter(task => task.id.startsWith("lcm-")).map(task => task.id)).toEqual(["lcm-2", "lcm-3"]);
    const task = tasks.find(task => task.id === `lcm-${lcm}`);
    expect(task?.only_when_needed).toBe(false);
    const run = runClockAlternativeTask(config, context, task!.id, { logger: quiet }, [primary!.signature]);
    const worker = run?.alternatives[0];
    expectRepeat(worker, lcm);
    expect(worker.id).toBe(witness.id);
    expect(worker.result.clock_windows).toEqual(witness.result.clock_windows);
    expect(worker.result.stability_check).toEqual(witness.result.stability_check);
    expect(run?.parts?.find(part => part.alternative_id === worker.id)).toMatchObject({
        window_cycle_ticks: period,
        plan: { terminal_swing_count: 1, lcm },
    });
    expect(new Set(alternatives.map(clock => clock.id)).size).toBe(alternatives.length);
});

test("keeps the 240-tick Copper Cable Fast clock when a longer repeat only tiles it", async () => {
    const config = await loadConfigFromFile(config_paths.COPPER_CABLE_FAST);
    const { alternatives, selected_index } = generateClockAlternatives(config, { logger: quiet });
    expect(alternatives[selected_index].result.simulation_duration.ticks).toBe(240);
    expect(alternatives.some(clock => /_lcm_/.test(clock.id))).toBe(false);
});

test("skips a verified Car Chest repeat whose only changed windows belong to a drill feeding the car", async () => {
    const config = await loadConfigFromFile(config_paths.IRON_PLATE_80_CAR_CHEST);
    const { context, primary, tasks } = planClockAlternatives(config, { logger: quiet });
    expect(context.window_cycle_ticks).toBe(288);
    expect(tasks.map(task => task.id)).toContain("lcm-9");
    expect(runClockAlternativeTask(config, context, "lcm-9", { logger: quiet }, [primary!.signature])).toBeNull();
});

test.each([
    { config: twin([5], 1.2), period: 800, computed: 1, repeats: [[2, 1600], [3, 2400]] },
    { config: twin([5], 960 / 801), period: 801, computed: 1, repeats: [[2, 1602]] },
])("offers the in-bounds repeats at $period ticks with computed LCM $computed", ({ config, period, computed, repeats }) => {
    const { context, primary, tasks } = planClockAlternatives(config, { logger: quiet });
    expect(context.window_cycle_ticks).toBe(period);
    expect(primary?.alternatives[0]?.result.computed_lcm).toBe(computed);
    expect(tasks.filter(task => task.id.startsWith("lcm-")).map(task => task.id)).toEqual(repeats.map(([lcm]) => `lcm-${lcm}`));
    for (const [lcm, ticks] of repeats) {
        const result = runClockAlternativeTask(config, structuredClone(context), `lcm-${lcm}`, { logger: quiet })?.alternatives[0]?.result;
        expect(result).toMatchObject({ simulation_duration: { ticks }, computed_lcm: computed, used_lcm: lcm });
        expect(plannedTerminalSwingCount(result!.output_cycle_plan)).toBe(1);
    }
});

test("offers multiples of a computed LCM greater than one even if the repeat plans tile the primary", () => {
    const config = twin([5], 2, 16, 8);
    const { context, primary, tasks } = planClockAlternatives(config, { logger: quiet });
    expect(primary?.alternatives[0]?.result.computed_lcm).toBe(2);
    expect(context.window_cycle_ticks).toBe(480);
    const repeats = tasks.filter(task => task.id.startsWith("lcm-"));
    expect(repeats.map(task => task.id)).toEqual(["lcm-4", "lcm-6"]);
    for (const task of repeats) {
        expect(runClockAlternativeTask(config, structuredClone(context), task.id, { logger: quiet })).toBeNull();
    }
});

const base = twin([5]);
test.each([
    { mode: "an explicit LCM", config: { ...base, overrides: { lcm: 1 } as PlanningOverrides } },
    { mode: "a forced swing count", config: { ...base, overrides: { terminal_swing_count: 1 } } },
    { mode: "a fractional period", config: gearSetpoint() },
    { mode: "fractional swing planning", config: gearSetpoint(), options: { fractional_swings: true } },
] satisfies { mode: string; config: PlanningConfig; options?: GenerateClockOptions }[])("adds no repeats for $mode", ({ mode, config, options }) => {
    const { primary, tasks } = planClockAlternatives(config, { ...options, logger: quiet });
    if (mode === "a fractional period") expect(primary?.alternatives[0]?.result.simulation_duration.exact_ticks?.denominator).toBe(4);
    if (mode === "fractional swing planning") expect(plannedWithFractionalSwings(primary!.alternatives[0].result.output_cycle_plan)).toBe(true);
    expect(tasks.filter(task => task.id.startsWith("lcm-"))).toEqual([]);
});

test("adds no repeats for a destroyed target", async () => {
    const config = await loadConfigFromFile(config_paths.IRON_ORE_VOIDER_400_EXACT_SPEED);
    expect(config.setpoint.counts).toBe("destroyed");
    expect(planClockAlternatives(config, { logger: quiet }).tasks.filter(task => task.id.startsWith("lcm-"))).toEqual([]);
});

test("adds no repeats for a fluid target", () => {
    const config = ConfigSchema.parse({
        setpoint: { item: { name: "molten-iron", quality: "normal" }, items_per_second: 75, copies: 1 },
        machines: [{ id: 1, recipe: { name: "iron-ore-melting", quality: 'normal' as const }, prototype: "foundry", crafting_speed: 4, productivity: 50 }],
        inserters: ["iron-ore", "calcite"].map((item, index) => ({ id: index + 1, prototype: "bulk-inserter", quality: "normal",
            stack_size: index === 0 ? 5 : 1, source: { type: "chest", id: index + 1 }, sink: { type: "machine", id: 1 }, filters: [itemRef(item)] })),
        chests: ["iron-ore", "calcite"].map((item, index) => ({ id: index + 1, type: "infinity-chest",
            item_filter: [{ item_name: itemRef(item), request_count: 50 }] })),
        belts: [],
    });
    expect(planClockAlternatives(config, { logger: quiet }).tasks.filter(task => task.id.startsWith("lcm-"))).toEqual([]);
});

test("adds no repeats after a primitive primary", () => {
    // The generation project runs the CommonJS build. Supply a primitive result at a period where both repeats would fit.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const generation: typeof import("./generate-clock") = require("../../dist/crafting/generate-clock");
    const result = generation.generateClockWithSwingBackoff(base, { logger: quiet, verify_as_built: true });
    const make = vi.spyOn(generation, "generateClockWithSwingBackoff").mockReturnValue({
        ...result,
        primitive_round_robin_polling: {
            strategy: "primitive-grouped", trigger: "initial-period-limit", requested_terminal_swing_count: 600,
            terminal_swing_count: 1, grouped_cycles: 1, construction_key: "test composition", loop_refinement: false,
            options: { share_windows: false, feeder_offset: 1, surplus_guard: false },
        },
    });
    try {
        const { context, tasks } = planClockAlternatives(base, { logger: quiet });
        expect(context).toMatchObject({ primitive_tried: true, window_cycle_ticks: 480 });
        expect(tasks.filter(task => task.id.startsWith("lcm-"))).toEqual([]);
    } finally {
        make.mockRestore();
    }
});
