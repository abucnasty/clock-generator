import { once } from "node:events";
import { resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { beforeAll, describe, expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import type { Config } from "../../config/schema";
import { fuelPlan, type FuelPlan } from "./fuel-view";
import { generateClockForConfig } from "../generate/generate-clock";
import { type BlueprintGenerationResult, type FuelConsumptionView } from "../plan/unclocked-run-types";
import { quiet } from "../generate-blueprint-test-helpers";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { expandStateTransitionHistory, type CompactStateTransitionHistory, type SerializableStateTransitionHistory } from "../sequence/compact-history";
import { unplannedInserterClocks } from "../sequence/unplanned-inserter-clock";

// The rocket fuel biochambers (ROCKET_FUEL_60), generated once for the describes below. The fuel consumption view of
// every clock alternative of the sample is checked on its recorded job (tests/game/builds/job-checks/samples.ts), with the alternatives; that no
// fuel plan is made for a build without a fuel inserter in rocket-fuel.test.ts.
let config: Config;
let result: BlueprintGenerationResult;
let plan: FuelPlan;
let view: FuelConsumptionView;

beforeAll(async () => {
    config = await loadConfigFromFile(config_paths.ROCKET_FUEL_60);
    result = generateClockForConfig(config, { logger: quiet });
    plan = result.fuel_plan!;
    view = result.fuel_consumption_view!;
});

describe("the fuel plan", () => {
    describe("rocket fuel biochambers on a 128 tick clock", () => {

        it("gives what each burner machine uses at its planned crafting share", () => {
            expect(plan.window_cycle_ticks).toBe(128);
            expect(plan.machines.map(machine => machine.machine_id)).toEqual(["machine:1", "machine:2", "machine:3"]);
            for (const machine of plan.machines) {
                expect(machine.fuel_item).toEqual({ name: "nutrients", quality: "normal" });
                expect(machine.crafting_share).toBeGreaterThan(0.5);
                expect(machine.crafting_share).toBeLessThan(1);
                expect(machine.effective_burn_rate_per_second).toBeCloseTo(machine.burn_rate_per_second * machine.crafting_share);
                expect(machine.burned_per_window_cycle).toBeCloseTo(machine.effective_burn_rate_per_second * 128 / 60);
                // what the machine burns in 192 ticks at its full energy consumption, rounded up: 11 and 9 nutrients
                expect(machine.insertion_limit).toBe(machine.machine_id === "machine:2" ? 9 : 11);
                expect(machine.insertion_limit_lasts_ticks).toBeCloseTo(machine.insertion_limit / machine.effective_burn_rate_per_second * 60);
                expect(machine.energy_consumption_bonus).toBeGreaterThan(0);
            }
        });

        it("gives the exported fuel clock of each fuel inserter and how often it should swing on it", () => {
            expect(plan.inserters.map(inserter => [inserter.inserter_id, inserter.machine_id, inserter.modulus])).toEqual([
                ["inserter:10", "machine:1", 192],
                ["inserter:12", "machine:2", 224],
                ["inserter:13", "machine:3", 192],
            ]);
            for (const inserter of plan.inserters) {
                const exported = result.unplanned_inserter_clocks![inserter.inserter_id];
                expect(inserter.modulus).toBe(exported.modulus);
                expect(inserter.window).toEqual(exported.window);
                expect(inserter.hand_size).toBe(16);
                expect(inserter.enables_per_minute).toBeCloseTo(3600 / inserter.modulus);
                expect(inserter.expected_swings_per_minute).toBeCloseTo(3600 / inserter.hand_lasts_ticks);
                // the window repeats while the insertion limit lasts, a hand of 16 lasts about half as long again
                expect(inserter.swing_share).toBeCloseTo(inserter.modulus / inserter.hand_lasts_ticks);
                expect(inserter.swing_share).toBeGreaterThan(0.45);
                expect(inserter.swing_share).toBeLessThan(0.7);
            }
        });

        it("counts the period and every fuel clock on one merged clock", () => {
            // lcm(128, 192, 224): the fuel clocks are divisors of 21 window cycles, a little shorter than the ticks the fuel
            // was sure to last in a run of the exported clock, less what a hand takes to arrive
            expect(plan.merged_clock_ticks).toBe(2688);
            expect(plan.separate_clocks_reason).toBeUndefined();
        });

        it("says why the fuel clocks are counted apart when there is no merged clock", () => {
            const registry = createEntityRegistryFromConfig(config);
            const fractional = fuelPlan(registry, unplannedInserterClocks(registry, 128), new Map(), 128.5)!;
            expect(fractional.merged_clock_ticks).toBeNull();
            expect(fractional.separate_clocks_reason).toBe("fractional_period");

            // fuel clocks that share no factor with a long window cycle
            const long_window_cycle = 2 ** 31 - 1;
            const too_long = fuelPlan(registry, unplannedInserterClocks(registry, 128), new Map(), long_window_cycle)!;
            expect(too_long.merged_clock_ticks).toBeNull();
            expect(too_long.separate_clocks_reason).toBe("merged_clock_too_long");
        });

        describe("the fuel consumption view", () => {
            it("covers a few hands of fuel for every machine", () => {
                const longest_hand = Math.max(...plan.inserters.map(inserter => inserter.hand_lasts_ticks));
                expect(view.duration_ticks).toBeGreaterThanOrEqual(3 * longest_hand);
                for (const inserter of plan.inserters) {
                    const swings = view.transfer_history.entities.find(entity => entity.entity_id === inserter.inserter_id)!.transfers;
                    expect(swings.length).toBeGreaterThanOrEqual(3);
                    // the view runs the exported fuel clock: every swing starts inside one of its windows. The recorded
                    // transfers are two ticks behind the clock, which stands at the view's clock_tick_at_start when the
                    // recording starts (0 where it starts again with the recording)
                    for (const swing of swings) {
                        const clock_tick = ((view.clock_tick_at_start ?? 0) + swing.start_tick + 2) % inserter.modulus;
                        expect(clock_tick).toBeGreaterThanOrEqual(inserter.window.start);
                        expect(clock_tick).toBeLessThanOrEqual(inserter.window.end);
                    }
                }
            });

            it("has the fuel each burner machine held, cut down to a few hundred samples", () => {
                expect(view.fuel_levels.map(levels => levels.machine_id)).toEqual(["machine:1", "machine:2", "machine:3"]);
                for (const levels of view.fuel_levels) {
                    expect(levels.min.length).toBe(levels.max.length);
                    expect(levels.min.length).toBeLessThanOrEqual(480);
                    expect(levels.min.length).toBe(Math.ceil(view.duration_ticks / levels.ticks_per_sample));
                    levels.min.forEach((min, index) => expect(min).toBeLessThanOrEqual(levels.max[index]));
                    expect(Math.min(...levels.min)).toBe(levels.min_level);
                    expect(Math.max(...levels.max)).toBe(levels.max_level);
                }
            });

            it("counts the fuel inserted and burned by each machine", () => {
                for (const levels of view.fuel_levels) {
                    const inserted = view.transfer_history.entities
                        .filter(entity => view.fuel_inserter_ids.includes(entity.entity_id) && entity.sink?.entity_id === levels.machine_id)
                        .flatMap(entity => entity.transfers)
                        .reduce((sum, transfer) => sum + transfer.amount, 0);
                    expect(levels.inserted).toBe(inserted);
                    // the machines burn what the plan says: their crafting share of the burn rate
                    const machine = plan.machines.find(it => it.machine_id === levels.machine_id)!;
                    const planned = machine.effective_burn_rate_per_second * view.duration_ticks / 60;
                    expect(levels.burned).toBeGreaterThan(planned * 0.95);
                    expect(levels.burned).toBeLessThan(planned * 1.05);
                }
            });

            it("says no machine ran out of fuel", () => {
                expect(view.ran_out_of_fuel).toBe(false);
                for (const levels of view.fuel_levels) {
                    expect(levels.empty_ticks).toBe(0);
                    expect(levels.first_empty_tick).toBeNull();
                    expect(levels.min_level).toBeGreaterThan(0);
                }
            });
        });
    });
});

/** The history as another thread reads it: the engine loaded there has a reason table of its own, with other numbers in it */
async function readElsewhere(history: CompactStateTransitionHistory): Promise<SerializableStateTransitionHistory> {
    const reader = new Worker(`
        const { parentPort, workerData } = require("node:worker_threads");
        const { reasonId } = require(workerData.reason_table);
        const { expandStateTransitionHistory } = require(workerData.compact_history);
        for (let index = 0; index < 1000; index++) reasonId("a reason of the reader " + index);
        parentPort.postMessage(expandStateTransitionHistory(workerData.history));
    `, {
        eval: true,
        workerData: {
            history,
            reason_table: resolve(__dirname, "../../../dist/state/reason-table.js"),
            compact_history: resolve(__dirname, "../../../dist/crafting/sequence/compact-history.js"),
        },
    });
    try {
        const [read] = await once(reader, "message") as [SerializableStateTransitionHistory];
        return read;
    } finally {
        await reader.terminate();
    }
}

describe("the state history of the fuel consumption view", () => {
    it("reads the same where the reason table is another one", async () => {
        const here = expandStateTransitionHistory(view.state_transition_history);
        expect(here.entities.flatMap(entity => entity.transitions).length).toBeGreaterThan(0);
        expect(await readElsewhere(view.state_transition_history)).toEqual(here);
    });
});

describe("fuel clocks made from a run of the exported clock", () => {
    it("measures how long the fuel slot's limit lasted each machine at the least", () => {
        for (const levels of view.fuel_levels) {
            expect(levels.limit_lasts_ticks).not.toBeNull();
            const machine = plan.machines.find(it => it.machine_id === levels.machine_id)!;
            expect(machine.insertion_limit_lasted_at_least_ticks).toBe(levels.limit_lasts_ticks);
            // a machine burns in bursts: the limit never lasts longer than at the rate it burns over a whole window cycle
            expect(levels.limit_lasts_ticks!).toBeLessThanOrEqual(machine.insertion_limit_lasts_ticks * 1.02);
            // and no shorter than while it crafts without a stop, which also burns a little extra as it starts
            expect(levels.limit_lasts_ticks!).toBeGreaterThanOrEqual(Math.floor(machine.insertion_limit / machine.burn_rate_per_second * 60 * 0.9));
        }
    });

    it("enables each fuel inserter within the ticks its machine's fuel was sure to last", () => {
        for (const inserter of plan.inserters) {
            const lasted = view.fuel_levels.find(it => it.machine_id === inserter.machine_id)!.limit_lasts_ticks!;
            // with room for the hand a window starts to arrive: 4 ticks to fill it from the belt and 4 of slack, 3 to
            // swing, 1 to drop and 2 spare
            expect(inserter.modulus).toBeLessThanOrEqual(lasted - 14);
            expect(result.unplanned_inserter_clocks![inserter.inserter_id].modulus).toBe(inserter.modulus);
        }
    });

    it("keeps every machine fuelled on those clocks, over two rounds of the one clock that holds them", () => {
        expect(view.duration_ticks).toBeGreaterThanOrEqual(2 * plan.merged_clock_ticks!);
        expect(view.ran_out_of_fuel).toBe(false);
        view.fuel_levels.forEach(levels => expect(levels.empty_ticks).toBe(0));
    });

    it("keeps the fuel clocks of the plan when no run is made", () => {
        const without_run = generateClockForConfig(config, { logger: quiet, fuel_consumption_view: false });
        expect(without_run.fuel_consumption_view).toBeUndefined();
        expect(Object.values(without_run.unplanned_inserter_clocks!).filter(clock => clock.kind === "fuel")).toHaveLength(3);
        without_run.fuel_plan!.machines.forEach(machine => expect(machine.insertion_limit_lasted_at_least_ticks).toBeUndefined());
    });
});
