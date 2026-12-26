import type { Config } from 'clock-generator/browser';
import type { ItemRef, LaneRole } from 'clock-generator/light';
import type { LaneRoleOfLane } from './types';

/**
 * The worker's answer to 'lane-roles': each lane the belts state, belt by belt and lane 1 first, with the role the
 * engine's lane facts give it (`laneFactsOfConfig`), marked where the engine's rule calls its item a by-product (`byProductRuleOf`)
 * and where the drop spacing reads the sharing of its belt's lanes (`beltsReadForSharing`)
 */
export function laneRolesAnswer(config: Pick<Config, 'belts'>, facts: { lanesOf(belt_id: number): readonly { role: LaneRole | null }[] },
    isByProduct: (belt_id: number, item: ItemRef) => boolean = () => false,
    drop_spacing: ReadonlySet<number> = new Set()): LaneRoleOfLane[] {
    return config.belts.flatMap(belt => facts.lanesOf(belt.id).map((lane, index) => {
        const item = belt.lanes[index]?.ingredient ?? null;
        return { belt_id: belt.id, lane: index + 1 as 1 | 2, role: lane.role, ...(item !== null && isByProduct(belt.id, item) && { by_product: true as const }),
            ...(drop_spacing.has(belt.id) && { drop_spacing: true as const }) };
    }));
}
