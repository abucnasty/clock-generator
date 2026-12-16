import { planningPeriodOf } from "../config/planning-period";
import { composedPeriod, periodAtLimit } from '../config/setpoint-rate';
import assert from '../common/assert';
import type { Config } from '../config/schema';
import { swingCountAllowed, withInternalTerminalSwingCount, type OutputSwingPass } from './output-swing-pass';
import { fraction } from '../data-types/fraction';
import { createEntityRegistryFromConfig } from './sequence/config-registry';
import { OutputCyclePlan } from './sequence/cycle/output-cycle';
import { OutputShareAllocationError } from './sequence/cycle/output-shares';
import { EntityTransferCountMap } from './sequence/cycle/swing-counts';
import { TargetProductionRate } from './target-production-rate';
import type { SwingWindowCycleRejection, WholeSwingArithmeticSnapshot } from './plan/clock-window-cycle-limit';

/**
 * Descending whole-swing window cycle arithmetic. Each count uses the existing planner again: fuel rounding and ignored
 * ingredients can change its denominators, so neither scaling a previous window cycle nor binary search is sound.
 * Creating entities reads immutable recipe facts only; this never creates state, prepares or simulates a build.
 */
export function* wholeSwingWindowCyclesBelow(
    snapshot: WholeSwingArithmeticSnapshot,
    limit_ticks: number,
    pass?: OutputSwingPass,
): Generator<SwingWindowCycleRejection & { at_limit?: boolean }> {
    const config = JSON.parse(snapshot.config_json) as Config;
    assert(config.setpoint.counts !== 'destroyed', 'Whole-swing window cycle time arithmetic needs an item-made target with integer output swings.');
    assert(Number.isSafeInteger(snapshot.terminal_swing_count) && snapshot.terminal_swing_count >= 1,
        'Whole-swing window cycle time arithmetic needs a positive integer initial count.');
    const registry = createEntityRegistryFromConfig(config);
    const target = TargetProductionRate.fromConfig(config.setpoint);
    for (let count = snapshot.terminal_swing_count - 1; count >= 1; count--) {
        if (!swingCountAllowed(pass, count)) continue;
        let plan: OutputCyclePlan;
        try {
            plan = OutputCyclePlan.create(target, registry, config, fraction(count), withInternalTerminalSwingCount(config, count).overrides);
        } catch (error) {
            if (planningPeriodOf(config) === undefined && error instanceof OutputShareAllocationError) continue;
            throw error;
        }
        const computed_lcm = EntityTransferCountMap.lcm(plan.entity_transfer_map, undefined, target.exact_setpoint);
        const effective_lcm = planningPeriodOf(config) ?? computed_lcm;
        const period = target.exact_setpoint && composedPeriod(plan.total_duration_ticks, effective_lcm, target.exact_setpoint);
        const window_cycle_ticks = period?.toDecimal() ?? OutputCyclePlan.ticksOfCycles(plan, effective_lcm);
        assert(Number.isFinite(window_cycle_ticks) && window_cycle_ticks > 0,
            `Window cycle time of ${window_cycle_ticks} ticks exceeds maximum allowed ${limit_ticks} ticks`);
        yield { terminal_swing_count: count, base_cycle_ticks: plan.total_duration_ticks.toDecimal(),
            computed_lcm, effective_lcm, window_cycle_ticks, limit_ticks, ...(period && { at_limit: periodAtLimit(period, limit_ticks, true) }) };
    }
}
