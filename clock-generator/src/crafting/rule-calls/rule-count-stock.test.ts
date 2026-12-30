import { trueStartsOfDump } from "./true-starts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfigFromFile } from "../../config/loader";
import { config_paths } from "../../config/config-paths";
import type { Config } from "../../config/schema";
import { simulateClockOnly } from "../trial/trial-long-run";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { withoutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { ruleCallsOfClock, ruleCallsOfSample } from "./rule-calls-of-sample";
import { ruleCount } from "./rule-count";
import { ruleCountInputOfStock } from "./rule-count-stock";
import { parseRecording } from "../../verification/recording";
import { ruleCountInputOfRecording } from "../../verification/recording-rule-count";
import { quiet } from "../generate-blueprint-test-helpers";

// The logistic science sample: one machine, two inserters. The figures are of its 4-swing clock of 176 ticks
// (planned-belt-slack), the selected clock of the strategies before Backward Scheduling, stable at 20.6 wake-ups a minute: two pickup windows a window cycle with the
// belt pickup slack inside them.
describe("the rule count of a simulated run", () => {
    let config: Config;
    let clock: ReturnType<typeof generateClockAlternatives>["alternatives"][number];
    let selected: ReturnType<typeof generateClockAlternatives>["alternatives"][number];

    let last_step: ReturnType<typeof withoutBackwardScheduling>;
    afterAll(() => { last_step.mockRestore(); });
    beforeAll(async () => {
        last_step = withoutBackwardScheduling();
        const sample = await loadConfigFromFile(config_paths.LOGISTIC_SCIENCE_240);
        // its lanes as one line each (no underground entrances): the selected clock is the same either way, and lines cost time
        config = { ...sample, belts: sample.belts.map(belt => ({ ...belt, lanes: belt.lanes.map(lane => ({ ...lane, underground_entrances: undefined })) })) as Config["belts"] };
        const { alternatives, selected_index } = generateClockAlternatives(config, { logger: quiet });
        selected = alternatives[selected_index];
        clock = alternatives.find(alternative => alternative.maker === "planned-belt-slack")!;
        expect(selected.maker).toBe("planned-belt-slack");
        expect(clock.verdict).toBe("stable");
        expect(clock.ranking.recovery_window_cycles).toBe(3);
    }, 180_000);

    it("generates the clock itself when ruleCallsOfSample is not given the alternatives, and finds the same calls", () => {
        const given = ruleCallsOfClock(config, selected);
        // The first repeat gives the next one its predecessor and wake-up history.
        expect(given.from_tick).toBe(176);
        expect(given.to_tick).toBe(352);
        expect(given.clocked_wake_ups_per_minute).toEqual({ here: 3600 / 176, long_run: 3600 / 176 });
        const generated = ruleCallsOfSample(config, { logger: quiet });
        expect(generated.clock.id).toBe(given.clock.id);
        expect(generated.clocked_wake_ups_per_minute).toEqual(given.clocked_wake_ups_per_minute);
        expect(generated.removal.w_removed_pooled).toBe(given.removal.w_removed_pooled);
    });

    it("says in the terms of the page why a clock without a long-run wakeup count has no calls", () => {
        const { wake_ups: _counted, ...as_built } = selected.result.stability_check.as_built!;
        const uncounted = { ...selected, result: { ...selected.result, stability_check: { ...selected.result.stability_check, as_built } } } as typeof selected;
        expect(() => ruleCallsOfClock(config, uncounted))
            .toThrow(/has no long-run wakeup count: its check failed before the long run, or the period is too long for one$/);
    });

    const stockOf = (window_cycles: number) => simulateClockOnly(
        { ...config, overrides: { ...config.overrides, terminal_swing_count: clock.result.used_terminal_swing_count } },
        clock.result.clock_windows, clock.result.simulation_duration.ticks, window_cycles, quiet);

    // The simulator counts the crafts a machine starts; it reads them nowhere. These figures use the 4-swing clock
    // from the staged start (empty machines), over 40 window cycles.
    it("records the crafts a machine starts without changing the run", () => {
        expect(clock.maker).toBe("planned-belt-slack");
        const stock = stockOf(40);
        expect(stock.ticks).toBe(7040);
        const machine = stock.machines[0];
        expect(machine.crafts_started).toHaveLength(stock.ticks);
        // a craft pays a product, and the productivity bar pays another for about each: 2792 finished for 1397 started
        expect(machine.products_finished.at(-1)).toBe(2792);
        expect(machine.crafts_started.at(-1)).toBe(1397);
        expect(machine.crafts_started.every((count, tick) => tick === 0 || count >= machine.crafts_started[tick - 1])).toBe(true);
        // the long run repeats from its first bin, so the wake-ups are the exact eternal rate over the one-period cycle
        expect(clock.result.stability_check.as_built!.long_run_proven).toBe(true);
        expect(clock.result.stability_check.as_built!.wake_ups!.wake_ups_per_minute).toBe(3600 / 176);
    });

    it("turns a stock and the config's entities into the rule count's input", () => {
        const stock = stockOf(10);
        const registry = createEntityRegistryFromConfig(config);
        const input = ruleCountInputOfStock(stock, registry, id => id === "inserter:1");
        expect(input.machines).toHaveLength(1);
        expect(input.machines[0]).toMatchObject({ machine_id: "machine:1", recipe: "logistic-science-pack" });
        expect(input.machines[0].working).toHaveLength(stock.ticks);
        expect(input.machines[0].working.some(it => it) && input.machines[0].working.some(it => !it)).toBe(true);
        expect(input.machines[0].crafts_started).toBe(stock.machines[0].crafts_started);
        expect(input.inserters.map(it => it.inserter_id).sort()).toEqual(stock.inserters.map(it => it.inserter_id).sort());
        const kinds = input.inserters.map(it => `${it.source_kind} to ${it.sink_kind}`).sort();
        expect(kinds).toEqual(["belt to machine", "machine to belt"]);
        expect(input.inserters.filter(it => it.wired).map(it => it.inserter_id)).toEqual(["inserter:1"]);
        const output = input.inserters.find(it => it.source_kind === "machine")!;
        expect(output).toMatchObject({ source_machine_id: "machine:1", sink_machine_id: null, items: [{ name: "logistic-science-pack", quality: "normal" }] });
        expect(output.states).toBe(stock.inserters.find(it => it.inserter_id === output.inserter_id)!.factorio_state);
    });

    it("gives each machine its true starts from the simulator's crafts_started", () => {
        const stock = stockOf(40);
        const input = ruleCountInputOfStock(stock, createEntityRegistryFromConfig(config), () => true);
        for (const [m, machine] of input.machines.entries()) {
            const started = stock.machines[m].crafts_started;
            expect(machine.true_starts?.filter(Boolean).length).toBe(started[started.length - 1] - started[0]);
        }
        const run = ruleCount(input.inserters, input.machines, Math.floor(stock.ticks / 3), stock.ticks);
        expect(run.true_start_unknown).toEqual([]);
    });

    it("works out the removal and the calls of a clock, over the ticks of its long run", () => {
        const calls = ruleCallsOfClock(config, clock);
        expect(calls.unwired_run.ticks).toBe(calls.clocked_run.ticks);
        expect(calls.unwired_run.groups.every(group => group.wired === 0)).toBe(true);
        expect(calls.clocked_run.groups.reduce((sum, group) => sum + group.wired, 0)).toBe(2);
        expect(calls.removal.newly_wired_inserters).toBe(2);
        expect(calls.removal.call).toMatchObject({ call: "clock", firm: true, region: "above 175.7", count: "true starts" });
        expect(calls.removal.groups.map(group => group.status)).toEqual(["newly wired", "newly wired"]);
        // its sinks are fed from belts at +0%: the true starts are the inferred ones, and the two counts agree
        expect(calls.removal_original.w_removed_pooled).toBeCloseTo(calls.removal.w_removed_pooled!, 9);
        expect(calls.removal_original.call).toMatchObject({ call: "clock", firm: true, region: "above 207.6", count: "original" });
        expect(calls.removal.w_removed_pooled).toBeCloseTo(562.5, 1);
    });
});

describe("the rule count of a recording of the game", () => {
    // two samples of a machine that finishes at sample 3, and an inserter that waits for items and then picks up
    const recording = parseRecording({
        format: "clock-generator-recording", version: 1, start_game_tick: 0, sample_count: 6,
        config: { inserters: [], belts: [] },
        machines: [{
            id: 7, name: "assembling-machine-3", recipe: "gear",
            samples: {
                status: [[0, "working"], [3, "item_ingredient_shortage"]],
                crafting_progress: [0, 0, 0, 0, 0, 0], bonus_progress: [0, 0, 0, 0, 0, 0],
                products_finished: [0, 0, 0, 1, 1, 1], inputs: {}, outputs: {},
            },
        }],
        inserters: [{
            id: 2, name: "fast-inserter", source: { type: "machine", id: 7 }, sink: { type: "belt", id: 1 }, stack_size: 2,
            samples: {
                held_count: [0, 0, 0, 0, 2, 2], held_item: [[0, ""], [4, "gear"]],
                status: [[0, "working"], [1, "waiting_for_source_items"], [3, "working"]],
            },
        }],
    });

    it("reads the ends, the items in the hand, and the machine's working status", () => {
        const input = ruleCountInputOfRecording(recording, id => id === "inserter:2");
        expect(input.machines).toEqual([{
            machine_id: "machine:7", recipe: "gear", products_finished: [0, 0, 0, 1, 1, 1],
            working: [true, true, true, false, false, false],
        }]);
        expect(input.inserters).toEqual([{
            inserter_id: "inserter:2", source_kind: "machine", sink_kind: "belt", source_machine_id: "machine:7", sink_machine_id: null,
            items: [{ name: "gear", quality: "normal" }], wired: true,
            states: ["working", "waiting_for_source_items", "waiting_for_source_items", "working", "working", "working"],
            held: [0, 0, 0, 0, 2, 2],
        }]);
    });

    it("counts a wake-up for the finish after the wait, and the pickup it explains no further", () => {
        const input = ruleCountInputOfRecording(recording, () => false);
        const run = ruleCount(input.inserters, input.machines, 0, 6);
        // waited at 2, the machine finished at 3: one wake-up; the hand rose at 4, one index after it: explained
        expect(run.inserters[0]).toMatchObject({ source_wake_ups: 1, sink_wake_ups: 0, pickups: 0, true_wake_ups: 1 });
        expect(run.groups[0]).toMatchObject({ key: "machine to belt | gear | gear > ", wired: 0 });
    });

    it("works out a machine's true starts by the series' method, from its status and products_finished", () => {
        // iron gear wheels take 0.5 s: at crafting speed 9 a craft moves 0.3 a tick
        const with_speed = parseRecording({
            ...JSON.parse(JSON.stringify(recording)),
            config: { inserters: [], belts: [], machines: [{ id: 7, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, crafting_speed: 9, productivity: 50 }] },
            machines: [{ ...JSON.parse(JSON.stringify(recording.machines[0])), recipe: "iron-gear-wheel" }],
        });
        const input = ruleCountInputOfRecording(with_speed, () => false);
        // the cut a dump holds: working (1) at samples 0 to 2, then a shortage
        const expected = trueStartsOfDump([1, 1, 1, 0, 0, 0], [0, 0, 0, 1, 1, 1], 0.3, 0.5, 6).start;
        expect(input.machines[0].true_starts).toEqual(expected);
        expect(input.machines[0].true_start_method).toEqual({
            machine_name: "assembling-machine-3", recipe: "iron-gear-wheel", delta: 0.3, productivity_bonus: 0.5,
        });
        // without the crafting speed the true starts are not known
        expect(ruleCountInputOfRecording(recording, () => false).machines[0].true_starts).toBeUndefined();
    });
});
