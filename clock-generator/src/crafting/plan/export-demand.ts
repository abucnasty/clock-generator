import { sameItem, type ItemRef } from "../../data/item-ref";
import { laneRateOf } from "../../config/setpoint-rate";
import type Fraction from "../../data-types/fraction";
import type { PlannerNode } from "../../data-types/planner-facts";

/**
 * What the export lanes of a belt ask of its fillers a cycle, in items: the rate of each lane, less what
 * inserters bring that the plan has already set (`set`). A lane that those fill asks nothing more
 */
export function exportDemandOf(
    nodes: ReadonlyMap<string, PlannerNode>,
    belt: string,
    cycle_ticks: Fraction,
    set: readonly { readonly item: ItemRef; readonly items: Fraction }[],
): { item: ItemRef; count: Fraction }[] {
    const left = set.map(it => ({ ...it }));
    return [...nodes.values()].flatMap(node => {
        if (node.kind !== "lane" || node.entity !== belt || !node.lane.listed || node.lane.item === null || !((node.lane.export_per_second ?? 0) > 0)) return [];
        const { item } = node.lane;
        let count = laneRateOf(node.lane.export_per_second!).multiply(cycle_ticks).divide(60);
        for (const part of left.filter(it => sameItem(it.item, item))) {
            const taken = part.items.subtract(count).get_numerator > 0 ? count : part.items;
            part.items = part.items.subtract(taken);
            count = count.subtract(taken);
        }
        return count.get_numerator > 0 ? [{ item, count }] : [];
    });
}
