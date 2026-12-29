import { describe, it, expect } from 'vitest';
import {
    computeMaxSwingsPerSubCycle,
    createAlternatingDistribution,
    SwingCapacityConstraints
} from './swing-distribution';
import { ConfigSchema } from '../../../config/schema';
import { itemRef } from '../../../data/item-ref';
import { fraction } from '../../../data-types/fraction';
import { planClockAlternatives } from '../../alternatives/alternatives-plan';
import { TargetProductionRate } from '../../generate/target-production-rate';
import { quiet } from '../../generate-blueprint-test-helpers';
import { unclockedRun } from '../../plan/unclocked-run-build';
import { createEntityRegistryFromConfig } from '../config-registry';
import { OutputCyclePlan } from './output-cycle';

describe('computeMaxSwingsPerSubCycle', () => {
    it.each<{ title: string, constraints: SwingCapacityConstraints, expected: number }>([
        {
            title: 'should return 100 (unlimited) when consumption rate matches insertion rate',
            // 16 items per 12 ticks: unlimited because consumption >= stack_size per swing
            constraints: { automated_insertion_limit: 32, consumption_rate_per_tick: 16 / 12, stack_size: 16, animation_total_ticks: 12 },
            expected: 100,
        },
        {
            title: 'should return limited swings when consumption is slower than insertion',
            // Items consumed per swing = 0.5 * 12 = 6
            // Net items per swing = 16 - 6 = 10
            // A swing is taken while the stock before it is under the limit of 32, and goes in whole:
            // before swing 2: 10, swing 3: 20, swing 4: 30 (all under 32), swing 5: 40 (not)
            constraints: { automated_insertion_limit: 32, consumption_rate_per_tick: 0.5, stack_size: 16, animation_total_ticks: 12 },
            expected: 4,
        },
        {
            // Factorio (factorio-benchmarks docs/mechanics, machines.md rules 1 and 3 and section 5, "A swung hand is
            // inserted whole"): a machine takes an ingredient while it is under its insertion limit, and a hand goes in whole.
            // The accumulator plant of the ACCUMULATOR_320 sample: iron limit 32, 24.925 iron a second, hands of 16 in a cycle
            // of 8 ticks. The third hand finds 2 * (16 - 3.32) = 25.4 under the limit and goes in; the fourth would find 38.
            // Counted with the limit as a cap on the stock after the drop it was 2, and the plan of 8/3 hands a cycle could
            // not be spread (3 in two of every three cycles).
            title: 'allows a hand while the stock before it is under the insertion limit, the hand going in whole',
            constraints: { automated_insertion_limit: 32, consumption_rate_per_tick: 24.925 / 60, stack_size: 16, animation_total_ticks: 8 },
            expected: 3,
        },
        {
            title: 'takes no second hand when the first leaves the stock at the limit',
            constraints: { automated_insertion_limit: 16, consumption_rate_per_tick: 0, stack_size: 16, animation_total_ticks: 8 },
            expected: 1,
        },
        {
            title: 'should return 1 when insertion limit equals stack size',
            constraints: { automated_insertion_limit: 16, consumption_rate_per_tick: 0, stack_size: 16, animation_total_ticks: 12 },
            expected: 1,
        },
        {
            title: 'should handle case where insertion limit is less than stack size',
            // floor(8 / 16) = 0, but we return at least 1
            constraints: { automated_insertion_limit: 8, consumption_rate_per_tick: 0, stack_size: 16, animation_total_ticks: 12 },
            expected: 1,
        },
        {
            title: 'should return 100 when consumption greatly exceeds stack size per animation',
            // 5 items per tick: 60 items consumed per swing
            constraints: { automated_insertion_limit: 16, consumption_rate_per_tick: 5, stack_size: 16, animation_total_ticks: 12 },
            expected: 100,
        },
    ])('$title', ({ constraints, expected }) => {
        expect(computeMaxSwingsPerSubCycle(constraints)).toBe(expected);
    });
});

describe('createAlternatingDistribution', () => {
    it.each([
        { total: 3, cycles: 2, max: 100, expected: [1, 2] },
        { total: 3, cycles: 3, max: 100, expected: [1, 1, 1] },
        { total: 1, cycles: 2, max: 100, expected: [0, 1] },
        // 4/3 = 1.33, so base=1, remainder=1; alternating spreads extras starting at index 1
        { total: 4, cycles: 3, max: 100, expected: [1, 1, 2] },
        { total: 5, cycles: 2, max: 100, expected: [2, 3] },
        { total: 6, cycles: 3, max: 100, expected: [2, 2, 2] },
        // 6/4 = 1.5, so base=1, remainder=2
        { total: 6, cycles: 4, max: 100, expected: [1, 2, 1, 2] },
        { total: 4, cycles: 2, max: 2, expected: [2, 2] },
    ])('spreads $total swings over $cycles cycles with a limit of $max', ({ total, cycles, max, expected }) => {
        expect(createAlternatingDistribution(total, cycles, max)).toEqual(expected);
    });

    it('should throw when max swings constraint is violated', () => {
        // Needs [2, 3] but max is 2
        expect(() => createAlternatingDistribution(5, 2, 2)).toThrow(/Cannot satisfy fractional swing constraint/);
    });

    it.each([
        { title: 'should throw for zero total swings', total: 0, cycles: 2 },
        { title: 'should throw for zero cycle multiplier', total: 3, cycles: 0 },
    ])('$title', ({ total, cycles }) => {
        expect(() => createAlternatingDistribution(total, cycles, 100)).toThrow();
    });
});

describe('alternating distribution properties', () => {
    it('keeps the total, cycle count and spread for every feasible cycle count up to ten swings', () => {
        for (let total = 1; total <= 10; total++) {
            for (let cycles = 1; cycles <= total; cycles++) {
                const result = createAlternatingDistribution(total, cycles, 100);
                const context = `${total} swings over ${cycles} cycles`;
                expect(result, context).toHaveLength(cycles);
                expect(result.reduce((a, b) => a + b, 0), context).toBe(total);
                expect(Math.max(...result) - Math.min(...result), context).toBeLessThanOrEqual(1);
            }
        }
    });
});

describe('fractional swings of an item that stacks lower than the hand', () => {
    it('fit under the insertion limit in the plan and in the simulator core: 40 single asteroid chunks a cycle', () => {
        // promethium science takes 25 chunks a craft and holds 50; a chunk stacks to 1, so a hand of 16 brings one a swing.
        // A cycle of one output hand is 1.6 crafts: 40 swings of chunks, and a tenth of a hand of quantum processors
        const inputs = ['promethium-asteroid-chunk', 'quantum-processor', 'biter-egg'].map(name => itemRef(name));
        const arm = { prototype: 'stack-inserter', quality: 'legendary', stack_size: 16 };
        const config = ConfigSchema.parse({
            setpoint: { item: itemRef('promethium-science-pack'), items_per_second: 2, copies: 1 },
            machines: [{ id: 1, recipe: itemRef('promethium-science-pack'), productivity: 0, crafting_speed: 2, prototype: 'assembling-machine-3' }],
            belts: [],
            chests: [...inputs.map((item_name, index) => ({ type: 'infinity-chest', id: index + 1, item_filter: [{ item_name, request_count: 100 }] })),
                { type: 'infinity-chest', id: 4, item_filter: [], remove_unfiltered_items: true }],
            inserters: [...inputs.map((item, index) => ({ ...arm, id: index + 1, source: { type: 'chest', id: index + 1 }, sink: { type: 'machine', id: 1 }, filters: [item] })),
                { ...arm, id: 4, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 4 } }],
            overrides: { terminal_swing_count: 1 },
        });
        const plan = OutputCyclePlan.create(TargetProductionRate.fromConfig(config.setpoint), createEntityRegistryFromConfig(config), config,
            fraction(1), config.overrides, undefined, true);
        const core_plan = unclockedRun(config, { logger: quiet, fractional_swings: true }).run.output_cycle_plan;
        for (const { swing_distribution } of [plan, core_plan]) {
            expect(swing_distribution?.get('inserter:1')?.swings_per_subcycle).toEqual(Array(10).fill(40));
        }
        // these swings wake the inserters more than a clock of the searches can, so the clock waits for them
        expect(planClockAlternatives(config, { logger: quiet }).tasks.find(task => task.id === 'fractional')?.fallback).toBe(true);
    });
});
