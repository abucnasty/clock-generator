import { describe, expect, it } from "vitest";
import { gearsAndSticksOfTwoMachines, reversed, STICK_OUTPUTS, type TwoProductBuild } from "../../../tests/configs/gears-and-sticks";
import { parseConfigFromObject } from "../../config/config-browser";
import type { Config } from "../../config/schema";
import Fraction, { fraction } from "../../data-types/fraction";
import { TargetProductionRate } from "../generate/target-production-rate";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { OutputCyclePlan } from "../sequence/cycle/output-cycle";
import { validateConfig, type ConfigValidation } from "./validate-config";
import { coreFluidCheck } from "./core-check";

/**
 * The sticks a second that each inserter moves in the plan, in hands of 16: by the output cycle plan in TypeScript, by the plan
 * that Check makes of the config, and by the planner of the simulator as a generation asks it
 */
function plannedSticks(config: Config): Record<"output_cycle" | "check" | "simulator", Map<number, Fraction>> {
    const plan = OutputCyclePlan.create(TargetProductionRate.fromConfig(config.setpoint), createEntityRegistryFromConfig(config), config, fraction(validateConfig(config).output_swings_per_cycle));
    const ofSticks = (entity: string, item: { name: string }, hands: Fraction, cycle_ticks: Fraction) => item.name !== "iron-stick" ? []
        : [[Number(entity.split(":")[1]), hands.multiply(16 * 60).divide(cycle_ticks)] as const];
    // two lanes that ask for sticks can be two entries of one inserter
    const summed = (rows: (readonly [number, Fraction])[]) => rows.reduce((sums, [id, sticks]) => sums.set(id, sticks.add(sums.get(id) ?? 0)), new Map<number, Fraction>());
    const ofTransferPlan = ({ transfer_plan, window_cycle_ticks, used_lcm }: ConfigValidation) => summed(transfer_plan.entities.flatMap(({ entity_id, item_transfers }) =>
        item_transfers.flatMap(it => ofSticks(entity_id, it.item_name, fraction(it.numerator, it.denominator), fraction(window_cycle_ticks, used_lcm)))));
    return {
        output_cycle: summed([...plan.entity_transfer_map.values()].flatMap(({ entity, item_transfers }) =>
            item_transfers.flatMap(it => ofSticks(entity.entity_id.id, it.item_name, it.transfer_count, plan.total_duration_ticks)))),
        check: ofTransferPlan(validateConfig(config)),
        simulator: ofTransferPlan(coreFluidCheck(config)),
    };
}

/** What a plan asks of machines 2 and 3, and what it brings onto belts, in sticks a second */
function asked(raw: Pick<TwoProductBuild, "inserters">, sticks: Map<number, Fraction>) {
    const sum = (ids: number[]) => ids.reduce((total, id) => total.add(sticks.get(id) ?? 0), fraction(0)).toDecimal();
    const from = (machine: number) => sum(raw.inserters.filter(it => it.source.type === "machine" && it.source.id === machine).map(it => it.id));
    return { machines: [from(2), from(3)], delivered: sum(raw.inserters.filter(it => it.id !== 2 && it.sink.type === "belt").map(it => it.id)) };
}

/** Machine 2 makes at most 5 sticks a second, and machine 3 `speed` times as many */
function expectShared({ machines: [first, second], delivered }: ReturnType<typeof asked>, sticks: number, speed: number): void {
    expect({ delivered, made: first + second }).toEqual({ delivered: sticks, made: sticks });
    expect(first).toBeLessThanOrEqual(5);
    expect(second).toBeLessThanOrEqual(5 * speed);
}

describe.each(STICK_OUTPUTS.flatMap(output => [1, 1 / 2].map(speed => ({ output, speed }))))("sticks of two machines, one $speed times as fast, onto $output", ({ output, speed }) => {
    it.each([4, 6, 7, 7.5])("at %d a second: neither is asked for more than it makes, and together they make the rate", sticks => {
        const raw = gearsAndSticksOfTwoMachines(output, speed, 2, sticks);
        for (const ordered of [raw, reversed(raw)]) {
            for (const plan of Object.values(plannedSticks(parseConfigFromObject(ordered) as Config))) expectShared(asked(raw, plan), sticks, speed);
        }
    });
});

describe("rates stated on the lanes, with setpoint", () => {
    /** The build with one rate for each lane of sticks, in the order of the belts */
    const stated = (output: (typeof STICK_OUTPUTS)[number], rates: number[]) => {
        const { setpoints: [gears], copies, belts, ...rest } = gearsAndSticksOfTwoMachines(output, 1 / 2, 2, 7);
        const left = [...rates];
        return { ...rest, setpoint: { ...gears, copies }, belts: belts.map(belt => {
            const lanes = (belt.lanes as { ingredient: { name: string } | null }[]).map(lane =>
                lane.ingredient?.name === "iron-stick" ? { ...lane, consumption_per_second: left.shift() } : lane);
            return lanes.some(lane => "consumption_per_second" in lane) ? { ...belt, strategy: "export", lanes } : { ...belt, lanes };
        }) };
    };

    it.each([
        ["both lanes of a belt", [1, 6]], ["both lanes of a belt", [6, 1]],
        ["two belts, each filled by both machines", [5, 2]], ["two belts, each filled by both machines", [2, 5]],
    ] as const)("onto %s, at %j a second, ask for 7 in all and no machine for more than it makes", (output, rates) => {
        const raw = stated(output, [...rates]);
        for (const plan of Object.values(plannedSticks(parseConfigFromObject(raw) as Config))) {
            expectShared(asked(raw, plan), 7, 1 / 2);
        }
    });
});
