import type { Config } from "../../config";
import { setpointsOf } from "../../config/setpoints-of";
import { rateDecimal } from "../../config/setpoint-rate";
import { sameItem, type ItemRef } from "../../data/item-ref";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { deliveredOf, exportedProductsOf, product_rates, type ExportShortfall } from "../trial/export-delivery";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";
import type { ClockRanking } from "../search";
import { statusOf, type ProductRate } from "./product-status";

/** What the clock makes of the first product: what the check found, and its rate */
interface FirstProduct {
    items_per_second?: number;
    ranking: Pick<ClockRanking, "meets_target_rate" | "rate_off_target">;
}

/**
 * The products of a listed clock, where the build states more than one: the first at the rate its assessment has; each other
 * one measured from what its fillers and takers moved over the judged part of the long run, where there was none at the rate
 * of the first period's shortfall, else over the run on the clock's windows alone, else over the clock's own run. It
 * underproduces where the first period or the long run found it short. Undefined for one product.
 */
export function productsOfClock(config: Config, result: BlueprintGenerationResult, first: FirstProduct): ProductRate[] | undefined {
    const list = setpointsOf(config);
    if (list.length < 2) return undefined;
    const copies = config.setpoint.copies ?? 1;
    const registry = createEntityRegistryFromConfig(config);
    const exported = exportedProductsOf(config, registry);
    const { as_built } = result.stability_check;
    // the final check where there is one: the check of the plan is of another run
    const shortfalls: readonly ExportShortfall[] = (as_built === undefined ? result.stability_check : as_built).export_shortfalls ?? [];
    const long_run = as_built?.[product_rates];
    const history = result.clock_only_run?.transfer_history ?? result.serializable_transfer_history;
    const moved = (id: string, item: ItemRef) => history.entities.filter(it => it.entity_id === id)
        .reduce((sum, it) => sum + it.transfers.filter(t => sameItem(t.item_name, item)).reduce((items, t) => items + t.amount, 0), 0);
    const shared = copies > 1 ? (belts: readonly number[], item: ItemRef) => config.belts.some(belt => belts.includes(belt.id)
        && belt.lanes.some(lane => lane.ingredient !== null && sameItem(lane.ingredient, item) && lane.sharing !== "per_copy")) : () => false;
    const [target, ...others] = list;
    const stated = rateDecimal(target.items_per_second);
    const made = first.items_per_second ?? 0;
    const first_short = !first.ranking.meets_target_rate && (first.ranking.rate_off_target ?? 0) < 0;
    return [
        { item: target.item, items_per_second: stated, made_per_second: made, status: statusOf(made, stated, first_short) },
        ...others.map((entry): ProductRate => {
            const product = exported.find(it => sameItem(it.item, entry.item));
            const stated_rate = rateDecimal(entry.items_per_second);
            const short = shortfalls.find(it => sameItem(it.item, entry.item));
            const over_long_run = long_run?.find(it => sameItem(it.item, entry.item));
            const per_copy = over_long_run?.delivered_per_second ?? short?.delivered_per_second
                ?? (product === undefined ? 0 : deliveredOf(product, id => moved(id, entry.item)) * 60 / result.simulation_duration.ticks);
            const made_rate = per_copy * copies;
            return { item: entry.item, items_per_second: stated_rate, made_per_second: made_rate, status: statusOf(made_rate, stated_rate, short !== undefined || over_long_run?.short === true),
                ...(shared(entry.belts ?? [], entry.item) && { not_checked: "shared_output_belt" as const }) };
        }),
    ];
}
