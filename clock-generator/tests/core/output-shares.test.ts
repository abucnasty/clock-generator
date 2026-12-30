import { withPlanningPeriod } from "../../src/config/planning-period";
import { describe, expect, it, vi } from "vitest";
import { itemRef, recipeRef } from "../../src/data/item-ref";
import { ConfigSchema, type Config } from "../../src/config";
import { config_paths } from "../../src/config/config-paths";
import { loadConfigFromFile } from "../../src/config/loader";
import { generateQuietClockAlternatives } from "../../src/crafting/alternatives/alternatives";
import { roundRobinPollingRefusedBeforeAnyCheck } from "../../src/crafting/candidates/round-robin-polling";
import { roundRobinPollingCycles } from "../../src/crafting/candidates/round-robin-polling-plan";
import { generateClockForConfig } from "../../src/crafting/generate/generate-clock";
import { computeMachineTargetRates } from "../../src/crafting/generate/machine-target-rates";
import { corePrepare } from "../../src/crafting/plan/core-check";
import { plannedOutputCycleOf, transferPlanOf } from "../../src/crafting/plan/unclocked-run-helpers";
import { runBuild, unclockedRun } from "../../src/crafting/plan/unclocked-run-build";
import { validateConfig } from "../../src/crafting/plan/validate-config";
import { createEntityRegistryFromConfig } from "../../src/crafting/sequence/config-registry";
import { OutputCyclePlan, plannedTerminalSwingCount } from "../../src/crafting/sequence/cycle/output-cycle";
import { recipeSharesOf } from "../../src/crafting/sequence/cycle/output-shares";
import { Entity, type Inserter } from "../../src/entities";
import { gearSetpoint } from "../configs/fractional-setpoint";

const quiet = { log() {}, warn() {}, error() {}, debug() {} };

function fourGearMachines(): Config {
    const config = gearSetpoint({ numerator: 240, denominator: 11 }, 4);
    const [input, output] = config.inserters;
    return {
        ...config,
        overrides: undefined,
        machines: [3.2, 2.5, 2.5, 3.2].map((crafting_speed, index) => ({
            ...config.machines[0], id: index + 1, crafting_speed,
        })),
        inserters: [1, 2, 3, 4].flatMap(id => [
            { ...input, id: id * 2 - 1, sink: { type: "machine", id } },
            { ...output, id: id * 2, source: { type: "machine", id } },
        ]),
    };
}

function roundedInputHands(): Config {
    const config = gearSetpoint({ numerator: 10, denominator: 1 }, 4, 3);
    const [input, output] = config.inserters;
    return {
        ...config,
        overrides: { terminal_swing_count: 2 },
        machines: [config.machines[0], { ...config.machines[0], id: 2, crafting_speed: 2.5 }],
        inserters: [1, 2].flatMap(id => [
            { ...input, id: id * 2 - 1, sink: { type: "machine", id }, stack_size: 3 },
            { ...output, id: id * 2, source: { type: "machine", id } },
        ]),
    };
}

function gearMachines(speeds: readonly number[], rate: number, count: number): Config {
    const config = gearSetpoint({ numerator: rate, denominator: 1 }, 4);
    const [input, output] = config.inserters;
    return {
        ...config,
        overrides: { terminal_swing_count: count },
        machines: speeds.map((crafting_speed, index) => ({ ...config.machines[0], id: index + 1, crafting_speed })),
        inserters: speeds.flatMap((_, index) => {
            const id = index + 1;
            return [{ ...input, id: 2 * id - 1, sink: { type: "machine", id } },
                { ...output, id: 2 * id, source: { type: "machine", id } }];
        }),
    };
}

function typeScriptPlan(config: Config, equal_output_shares?: true) {
    const registry = createEntityRegistryFromConfig(config);
    const prepared = corePrepare(config, false);
    const { output_cycle_plan, all_output_inserters } = plannedOutputCycleOf(config, registry, new Map(prepared.crafts), quiet, false, equal_output_shares);
    const { recipe_lcm } = transferPlanOf(config, output_cycle_plan, registry);
    return sharesOf(output_cycle_plan, recipe_lcm, all_output_inserters);
}

function nativePlan(config: Config, equal_output_shares?: true) {
    const options = { logger: quiet, equal_output_shares };
    const run = runBuild(config, options);
    const takers = run.entity_registry.getAll().filter(Entity.isInserter)
        .filter(arm => run.output_inserter_ids.has(arm.entity_id.id));
    return sharesOf(run.output_cycle_plan, run.recipe_lcm, takers);
}

function sharesOf(plan: OutputCyclePlan, lcm: number, takers: readonly Inserter[]) {
    return {
        period: OutputCyclePlan.ticksOfCycles(plan, lcm),
        requested: plannedTerminalSwingCount(plan),
        hands: [...takers].sort((a, b) => a.entity_id.number - b.entity_id.number).map(arm =>
            plan.entity_transfer_map.getOrThrow(arm.entity_id).total_transfer_count.multiply(lcm).toDecimal()),
    };
}

function ledgerOf(plan: OutputCyclePlan, lcm: number) {
    return {
        period: OutputCyclePlan.ticksOfCycles(plan, lcm),
        requested: plannedTerminalSwingCount(plan),
        transfers: Object.fromEntries([...plan.entity_transfer_map.values()].map(transfer => [
            transfer.entity.entity_id.id,
            transfer.item_transfers.map(({ item_name, transfer_count }) => [item_name, transfer_count.multiply(lcm).toDecimal()]),
        ])),
    };
}

function expectLedgers(config: Config, period: number, requested: number, arm_hands: readonly number[]) {
    const expected = { period, requested, transfers: Object.fromEntries(arm_hands.map((hands, index) =>
        [`inserter:${index + 1}`, [[itemRef(index % 2 === 0 && index < 2 * config.machines.length ? "iron-plate" : "iron-gear-wheel"), hands]]])) };
    const registry = createEntityRegistryFromConfig(config);
    const { output_cycle_plan } = plannedOutputCycleOf(config, registry, new Map(corePrepare(config, false).crafts), quiet);
    const { recipe_lcm } = transferPlanOf(config, output_cycle_plan, registry);
    const run = runBuild(config, { logger: quiet });
    expect(ledgerOf(output_cycle_plan, recipe_lcm)).toEqual(expected);
    expect(ledgerOf(run.output_cycle_plan, run.recipe_lcm)).toEqual(expected);
}

describe("same-recipe output shares", () => {
    it("does not share output across qualities of the same recipe", () => {
        const config = gearMachines([4, 2.5], 4, 1);
        config.machines[1].recipe = recipeRef("iron-gear-wheel", "uncommon");
        const registry = createEntityRegistryFromConfig(config);
        const machines = registry.getAll().filter(Entity.isMachine);

        expect(machines).toHaveLength(2);
        expect(recipeSharesOf(config, machines, registry, 4)).toEqual([]);
    });

    it("normalizes rates even when 44 ticks only have room for two of four hands", () => {
        const rates = computeMachineTargetRates(fourGearMachines());
        expect(rates.map(machine => machine.output_rate_per_second)).toEqual([
            expect.closeTo(6.1244019139, 8), expect.closeTo(4.7846889952, 8),
            expect.closeTo(4.7846889952, 8), expect.closeTo(6.1244019139, 8),
        ]);
    });

    it("retries a short cycle at a longer period in both planners", () => {
        const config = fourGearMachines();
        const ts = typeScriptPlan(config);
        const native = runBuild(config, { logger: quiet });
        const takers = native.entity_registry.getAll().filter(Entity.isInserter)
            .filter(arm => native.output_inserter_ids.has(arm.entity_id.id));
        const core = sharesOf(native.output_cycle_plan, native.recipe_lcm, takers);
        expect(core).toEqual(ts);
        expect(ts.period).toBeGreaterThan(44);
        expect(ts.hands.reduce((sum, hands) => sum + hands, 0)).toBe(ts.period / 11);
        for (const [index, hands] of ts.hands.entries()) {
            expect(Number.isInteger(hands)).toBe(true);
            expect(hands).toBeLessThanOrEqual(Math.floor([6.4, 5, 5, 6.4][index] * ts.period / 240));
        }
    });

    it.each([
        ["TypeScript", typeScriptPlan],
        ["native", (config: Config) => runBuild(config, { logger: quiet })],
    ])("%s names the machines, demand and caps when the 44-tick period is forced", (_, plan) => {
        const config = { ...fourGearMachines(), overrides: { terminal_swing_count: 1, lcm: 1 } };
        const reason = /Output shares.*4 hands.*44 ticks.*machine:1.*1 hand.*machine:2.*0 hands.*machine:3.*0 hands.*machine:4.*1 hand/;
        expect(() => plan(config)).toThrow(reason);
    });

    it("gives the residual hand to the machine with spare capacity", () => {
        const config = gearMachines([0.475, 1.775], 4, 4);
        // Free capacities of 1.9 and 7.1 hands in 480 ticks give a larger remainder to the first machine.
        // Its whole cap is 1, so the second machine takes the residual and reaches its cap of 7.
        expectLedgers(config, 480, 4, [4, 1, 28, 7]);
    });

    it("breaks a tied residual by machine ID when machines and transfers are reordered", () => {
        const config = gearMachines([4, 4, 1.5], 6, 2);
        const reordered = { ...config, machines: [...config.machines].reverse(), inserters: [...config.inserters].reverse() };
        // The two fast machines tie for the last hand. Their caps are 8 each, and the slow machine's cap is 3.
        for (const input of [config, reordered]) expectLedgers(input, 240, 2, [12, 3, 8, 2, 4, 1]);
    });

    it("plans whole hands for both takers using their shared two-hand quantum", () => {
        const config = gearMachines([4, 2.5], 8, 4);
        const two_takers = { ...config, inserters: [...config.inserters, { ...config.inserters[1], id: 5 }] };
        // In 240 ticks the machine caps are 8 and 5. The shared quantum gives 4 hands to each machine
        // instead of the 5 and 3 that would split one hand between the first machine's two takers.
        expectLedgers(two_takers, 240, 4, [16, 2, 16, 4, 2]);
    });
});

describe("Round-Robin Polling with output shares", () => {
    it("refuses its shorter repeat in the applicability check", () => {
        const plan = unclockedRun(roundedInputHands(), { logger: quiet });
        const { entity_registry, swing_counts, recipe_lcm, output_cycle_plan } = plan.run;
        expect(recipe_lcm).toBe(3);
        expect(roundRobinPollingCycles(entity_registry, swing_counts, undefined, output_cycle_plan.production_rate.exact_setpoint)).toBe(1);
        expect(roundRobinPollingRefusedBeforeAnyCheck(plan)).toBe(true);
    });

    it("returns the existing fallback after refusing its shorter repeat during generation", () => {
        const log = vi.fn();
        const result = generateClockForConfig(roundedInputHands(), { logger: { ...quiet, log }, verify_as_built: true, shared_windows: true });
        expect(log).toHaveBeenCalledWith(expect.stringMatching(/Round-Robin Polling does not apply: Output shares cannot fit 4 hands in 96 ticks/));
        expect(result.stability_check.holds).toBe(false);
    });

    it("reports the named refusal when the same repeat is forced by the config", () => {
        const config = roundedInputHands();
        expect(() => generateClockForConfig(withPlanningPeriod(config, 1), { logger: quiet }))
            .toThrow(expect.objectContaining({ reason: { code: "output_share_limit", hands_required: "4", window_cycle_ticks: 96 } }));
    });
});

describe("equal output shares at the final repeating period", () => {
    it.each([typeScriptPlan, nativePlan])("%# keeps an explicit swing count and period when equal hands fit", plan => {
        const config = { ...fourGearMachines(), setpoint: { item: itemRef("iron-gear-wheel"), items_per_second: 20, copies: 1 },
            overrides: { terminal_swing_count: 1, lcm: 11 } };
        expect(plan(config)).toEqual({ period: 528, requested: 1, hands: [12, 10, 10, 12] });
        expect(plan(config, true)).toEqual({ period: 528, requested: 1, hands: [11, 11, 11, 11] });
    });

    it.each([typeScriptPlan, nativePlan])("%# declines equal hands above the slow machines' caps even when the group has spare capacity", plan => {
        const config = { ...fourGearMachines(), overrides: { terminal_swing_count: 1, lcm: 12 } };
        expect(plan(config)).toEqual({ period: 528, requested: 1, hands: [13, 11, 11, 13] });
        expect(() => plan(config, true)).toThrow(/Equal shares need 12 hands per machine/);
    });

    it.each([typeScriptPlan, nativePlan])("%# declines a period with fractional upstream hands though all terminal caps fit", plan => {
        const config = roundedInputHands();
        expect(plan(config, true)).toEqual({ period: 288, requested: 2, hands: [6, 6] });
        const forced = withPlanningPeriod(config, 1);
        expect(() => plan(forced, true)).toThrow(/Equal shares need whole swings.*inserter:[13].*iron-plate/);
    });

    it.each([typeScriptPlan, nativePlan])("%# refuses a drill in items, not in swings", async plan => {
        // one swing of 16 bricks takes 64/3 stone from the drill of each furnace, and unlike speeds make the planner check equal shares
        const one = await loadConfigFromFile(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT);
        const [machine, arm, drill] = [one.machines[0], one.inserters[0], one.drills!.configs[0]];
        const config = withPlanningPeriod({ ...one, overrides: { terminal_swing_count: 1 },
            machines: [machine, { ...machine, id: 2, crafting_speed: 95 }],
            inserters: [arm, { ...arm, id: 2, source: { type: "machine", id: 2 } }],
            drills: { ...one.drills, configs: [drill, { ...drill, id: 2, target: { type: "machine", id: 2 } }] } }, 1);
        expect(() => plan(config, true)).toThrow(/Equal shares need a multiple of 16 items at drill:1 for .*stone/i);
    });
});

/** Utility science machines of these speeds, each with its own inserters: speeds of 7 in all make 1 a second without productivity */
function utilityScience(speeds: readonly number[], items_per_second: Config["setpoint"]["items_per_second"], productivity = 0): Config {
    const parts = [["low-density-structure", 12], ["processing-unit", 8], ["flying-robot-frame", 4]] as const;
    const arm = { prototype: "bulk-inserter", quality: "legendary" };
    return ConfigSchema.parse({
        format: 2,
        setpoint: { item: itemRef("utility-science-pack"), items_per_second, copies: 1 },
        machines: speeds.map((crafting_speed, index) => ({
            id: index + 1, recipe: recipeRef("utility-science-pack"), prototype: "assembling-machine-3", crafting_speed, productivity,
        })),
        belts: [],
        chests: [
            { id: 1, type: "infinity-chest", item_filter: parts.map(([name]) => ({ item_name: itemRef(name), request_count: 100 })) },
            { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
        ],
        inserters: speeds.flatMap((_, index) => {
            const machine = { type: "machine", id: index + 1 };
            return [
                ...parts.map(([name, stack_size], part) => ({ ...arm, id: 4 * index + part + 1, source: { type: "chest", id: 1 }, sink: machine, stack_size, filters: [itemRef(name)] })),
                { ...arm, id: 4 * index + 4, source: machine, sink: { type: "chest", id: 2 }, stack_size: 12 },
            ];
        }),
    });
}

/** The window cycle Check plans, and the hands each machine's output inserter moves in it */
function checked(config: Config) {
    const { transfer_plan, used_lcm, window_cycle_ticks } = validateConfig(config);
    return { window_cycle_ticks, hands: config.machines.map(({ id }) => {
        const [{ numerator, denominator }] = transfer_plan.entities.find(entity => entity.entity_id === `inserter:${4 * id}`)!.item_transfers;
        return numerator * used_lcm / denominator;
    }) };
}

describe("machines of one recipe at their joint capacity", () => {
    it.each([
        { speeds: [2, 5], window_cycle_ticks: 10_080, hands: [4, 10] },
        { speeds: [5, 2], window_cycle_ticks: 10_080, hands: [10, 4] },
        { speeds: [1, 6], window_cycle_ticks: 10_080, hands: [2, 12] },
        { speeds: [1, 2, 4], window_cycle_ticks: 15_120, hands: [3, 6, 12] },
    ])("passes Check at speeds $speeds, and Generate's clock keeps the rate", ({ speeds, window_cycle_ticks, hands }) => {
        const config = utilityScience(speeds, 1);
        expect(checked(config)).toEqual({ window_cycle_ticks, hands });
        // no one count is true of each machine
        expect(validateConfig(config)).not.toHaveProperty("even_output_swings");

        const { alternatives, selected_index } = generateQuietClockAlternatives(config);
        const { verdict, result } = alternatives[selected_index];
        expect(verdict).toBe("stable");
        expect(result.simulation_duration.ticks).toBe(window_cycle_ticks);
        expect(result.stability_check.as_built?.actual_output_items).toBe(window_cycle_ticks / 60);
    });

    it("counts the productivity and a decimal speed exactly", () => {
        expect(checked(utilityScience([2, 5], 1.4, 40)).hands).toEqual([28, 70]);
        expect(checked(utilityScience([2, 5.5], { numerator: 15, denominator: 14 })).hands).toEqual([8, 22]);
    });

    it("refuses a target slightly over the capacity", () => {
        const refusal = "Machines 1 and 2 (utility science pack) craft at most 0.3333 a second together. The target needs 0.3334 crafts a second of them";
        expect(() => validateConfig(utilityScience([2, 5], 1.0001))).toThrow(refusal);
        // over by less than the rounding that the capacity check allows: the whole hands still do not fit
        expect(() => validateConfig(utilityScience([2, 5], { numerator: 2_000_000_001, denominator: 2_000_000_000 })))
            .toThrow(/^Output shares cannot fit 2 hands in 1439\.99999928 ticks\. Machine 1: 0 hands .*, machine 2: 1 hand /);
    });

    it("plans equal machines and rates that are whole decimals as before", () => {
        expect(checked(utilityScience([3.5, 3.5], 1))).toEqual({ window_cycle_ticks: 1440, hands: [1, 1] });
        expect(checked(utilityScience([7, 14], 3))).toEqual({ window_cycle_ticks: 1440, hands: [2, 4] });
    });
});
