import { ItemMap, sameItem, type ItemRef } from "../../data/item-ref";
import { laneRateOf } from "../../config/setpoint-rate";
import type Fraction from "../../data-types/fraction";
import type { PlannerNode } from "../../data-types/planner-facts";

/**
 * What the export lanes of a belt ask of its fillers a cycle, in items: the rates of its lanes added up by item, less
 * what inserters bring that the plan has already set (`set`). An item that those fill asks nothing more. It is one demand an
 * item, since an inserter onto the belt fills either lane and a machine has its output only once to give.
 */
export function exportDemandOf(
    nodes: ReadonlyMap<string, PlannerNode>,
    belt: string,
    cycle_ticks: Fraction,
    set: readonly { readonly item: ItemRef; readonly items: Fraction }[],
): { item: ItemRef; count: Fraction }[] {
    const demands = new ItemMap<Fraction>();
    for (const node of nodes.values()) {
        if (node.kind !== "lane" || node.entity !== belt || !node.lane.listed || node.lane.item === null || !((node.lane.export_per_second ?? 0) > 0)) continue;
        const count = laneRateOf(node.lane.export_per_second!).multiply(cycle_ticks).divide(60);
        demands.set(node.lane.item, demands.get(node.lane.item)?.add(count) ?? count);
    }
    return [...demands].flatMap(([item, asked]) => {
        const count = set.filter(it => sameItem(it.item, item)).reduce((rest, part) => rest.subtract(part.items), asked);
        return count.get_numerator > 0 ? [{ item, count }] : [];
    });
}
