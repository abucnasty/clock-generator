import { ItemMap, sameItem, type ItemRef } from "../data/item-ref";
import Fraction, { fraction } from "../data-types/fraction";
import { Entity, EntityId, type ReadableEntityRegistry } from "../entities";
import { createEntityRegistryFromConfig } from "../crafting/sequence/config-registry";
import { withByProductLanes } from "./by-product-lanes";
import { laneRateOf, perCopyRateOf, type SetpointRate } from "./setpoint-rate";
import { secondarySetpointOf } from "./stated-lane";
import type { Config } from "./schema";
import type { TargetCounts } from "./schema-entities";

/** A product that the build must deliver, and its rate for all copies together and for one */
export interface BuildSetpoint {
    readonly item: ItemRef;
    readonly counts: TargetCounts;
    readonly items_per_second: SetpointRate;
    readonly per_copy: Fraction;
    /**
     * Every entry after the first: the numbers of its output belts, in the order of the belts. An output belt has a lane of
     * the item with a rate, and an inserter of the build drops the item onto it.
     */
    readonly belts?: readonly number[];
}

/**
 * Source of truth: what the build has to deliver. The first entry is the setpoint, which sets the output cycle. Then one
 * entry for each other item that leaves on output belts, in the order of the belts: the rates of its lanes on those belts
 * added up as exact fractions, which is one copy's, times the copies. A belt with a rate that nothing in the build fills is
 * no output belt, and an item with no output belt is not in the list. A by-product's lane has no rate (`withByProductLanes`).
 * The setpoint's item on a lane with a rate is left out, but where the setpoint counts the item destroyed: the lane counts
 * what is made. The same for a configuration written with `setpoints` and for one that states the rates on its lanes.
 * Every check of what the build delivers reads it here. `registry` is the build's, made here where it is not given.
 */
export function setpointsOf(config: Config, registry?: Pick<ReadableEntityRegistry, "getAll">): BuildSetpoint[] {
    const { setpoint } = config;
    const first: BuildSetpoint = { item: setpoint.item, counts: setpoint.counts ?? "made", items_per_second: setpoint.items_per_second,
        per_copy: perCopyRateOf(setpoint.items_per_second, setpoint.copies) };
    const rates = new ItemMap<{ per_copy: Fraction; belts: number[] }>();
    const fills = fillsOf(config, registry);
    for (const belt of withByProductLanes(config).belts) {
        for (const lane of belt.lanes) {
            const rate = secondarySetpointOf(lane);
            if (rate === undefined || lane.ingredient === null || !fills(belt.id, lane.ingredient)) continue;
            if (setpoint.counts !== "destroyed" && sameItem(lane.ingredient, setpoint.item)) continue;
            const known = rates.get(lane.ingredient) ?? { per_copy: fraction(0), belts: [] };
            rates.set(lane.ingredient, { per_copy: known.per_copy.add(laneRateOf(rate)), belts: known.belts.includes(belt.id) ? known.belts : [...known.belts, belt.id] });
        }
    }
    return [first, ...[...rates].map(([item, { per_copy, belts }]): BuildSetpoint =>
        ({ item, counts: "made", items_per_second: per_copy.multiply(fraction(setpoint.copies)).toDecimal(), per_copy, belts }))];
}

/**
 * Whether an inserter of the build drops an item onto a belt. Where the build cannot be read into entities, every belt
 * counts as filled: a rate is then kept rather than let off.
 */
function fillsOf(config: Config, given?: Pick<ReadableEntityRegistry, "getAll">): (belt: number, item: ItemRef) => boolean {
    let registry = given;
    if (registry === undefined) {
        try {
            registry = createEntityRegistryFromConfig(config);
        } catch {
            return () => true;
        }
    }
    const inserters = registry.getAll().filter(Entity.isInserter);
    return (belt, item) => inserters.some(it => EntityId.isBelt(it.sink.entity_id) && it.sink.entity_id.number === belt && it.filtered_items.has(item));
}
