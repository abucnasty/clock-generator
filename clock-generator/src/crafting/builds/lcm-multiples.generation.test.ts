import { withPlanningPeriod } from "../../config/planning-period";
import { itemRef } from "../../data/item-ref";
import { openNativeSession } from "../../node";
import { expect, test } from "vitest";
import { ConfigSchema, type Config } from "../../config";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { type ClockAlternative } from "../alternatives/alternatives-types";
import { plannedTerminalSwingCount } from "../sequence/cycle/output-cycle";
import { AS_BUILT_START_PHASES, FULL_CHECK_START_PHASES, withExportedWiring } from "../trial/trial-core";
import { disturbanceTrialOf } from "../trial/trial-long-run";
import { leaveOutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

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
    { name: "twin-m1", arms: [5], lcm: 2, period: 960, output: 32, pinnedWakeups: 187.5, explicitStartPhases: null },
    // The explicit three-cycle clock is tightened and confirmed on the full set of starts.
    { name: "twin-m3", arms: [5, 6], lcm: 3, period: 1440, output: 48, pinnedWakeups: 317.5, explicitStartPhases: FULL_CHECK_START_PHASES },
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
test("makes the same clocks for two periods of one build in one session as in fresh sessions", async () => {
    const config = await loadConfigFromFile(config_paths.COPPER_CABLE_FAST);
    const clockOf = (lcm: number) => {
        const { alternatives, selected_index } = generateClockAlternatives(withPlanningPeriod(config, lcm), { logger: quiet });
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
