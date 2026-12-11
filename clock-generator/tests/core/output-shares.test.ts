import { describe, expect, it } from "vitest";
import type { Config } from "../../src/config";
import { computeMachineTargetRates } from "../../src/crafting/machine-target-rates";
import { corePrepare } from "../../src/crafting/plan/core-check";
import { plannedOutputCycleOf, runBuild, transferPlanOf } from "../../src/crafting/plan/unclocked-run";
import { createEntityRegistryFromConfig } from "../../src/crafting/sequence/config-registry";
import { OutputCyclePlan, plannedTerminalSwingCount } from "../../src/crafting/sequence/cycle/output-cycle";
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

function typeScriptPlan(config: Config) {
    const registry = createEntityRegistryFromConfig(config);
    const prepared = corePrepare(config, false);
    const { output_cycle_plan, all_output_inserters } = plannedOutputCycleOf(config, registry, new Map(prepared.crafts), quiet);
    const { recipe_lcm } = transferPlanOf(config, output_cycle_plan, registry);
    return sharesOf(output_cycle_plan, recipe_lcm, all_output_inserters);
}

function sharesOf(plan: OutputCyclePlan, lcm: number, takers: readonly Inserter[]) {
    return {
        period: OutputCyclePlan.ticksOfCycles(plan, lcm),
        requested: plannedTerminalSwingCount(plan),
        hands: [...takers].sort((a, b) => a.entity_id.number - b.entity_id.number).map(arm =>
            plan.entity_transfer_map.getOrThrow(arm.entity_id).total_transfer_count.multiply(lcm).toDecimal()),
    };
}

describe("same-recipe output shares", () => {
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
});
