import { ItemMap, sameItem, type ItemRef } from "../data/item-ref";
import Fraction, { fraction } from "../data-types/fraction";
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
}

/**
 * Source of truth: what the build has to deliver. The first entry is the setpoint, which sets the output cycle. Then one
 * entry for each other item that leaves on lanes with a rate, in the order of the belts: the rates of its lanes added up,
 * which is one copy's, times the copies. A by-product's lane has no rate (`withByProductLanes`), and the setpoint's item on
 * a lane with a rate is left out, as the check of the export belts does. The same for a configuration written with
 * `setpoints` and for one that states the rates on its lanes. New code that asks what the build has to deliver reads it here.
 */
export function setpointsOf(config: Config): BuildSetpoint[] {
    const { setpoint } = config;
    const first: BuildSetpoint = { item: setpoint.item, counts: setpoint.counts ?? "made", items_per_second: setpoint.items_per_second,
        per_copy: perCopyRateOf(setpoint.items_per_second, setpoint.copies) };
    const rates = new ItemMap<Fraction>();
    for (const belt of withByProductLanes(config).belts) {
        for (const lane of belt.lanes) {
            const rate = secondarySetpointOf(lane);
            if (rate === undefined || lane.ingredient === null || sameItem(lane.ingredient, setpoint.item)) continue;
            rates.set(lane.ingredient, (rates.get(lane.ingredient) ?? fraction(0)).add(laneRateOf(rate)));
        }
    }
    return [first, ...[...rates].map(([item, per_copy]): BuildSetpoint =>
        ({ item, counts: "made", items_per_second: per_copy.multiply(fraction(setpoint.copies)).toDecimal(), per_copy }))];
}
