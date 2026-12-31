import { pushTo } from "../../common/group-by";
import { sameItem, type ItemRef } from "../../data/item-ref";
import { BeltSpeed, Entity, Inserter, ReadableEntityRegistry } from "../../entities";
import { isDeadEnd } from "../../entities/traits/lane-facts";
import type { BeltLineTakers } from "./wake-ups-types";

/**
 * The belt lines each inserter that takes from a belt takes from (every lane of its belt, whatever its pickup), with the
 * inserters whose takes move each line: the wake-up rule "kept-lists" works out from their recorded takes when a line is
 * moving (`BeltLineTakers`). A taker is put on every lane with an item it takes, and where both lanes carry the same item
 * on the nearer one: the lane a backed-up belt gives it its stacks from. A lane is one line here, as in the simulator: the
 * places where the game splits it (a drop, a side load, an underground belt, a splitter) are not known.
 */
export function beltLinesOf(registry: ReadableEntityRegistry): Map<string, BeltLineTakers[]> {
    const inserters = registry.getAll().filter(Entity.isInserter);
    const lines = new Map<string, BeltLineTakers[]>();
    const takers = new Map<string, string[]>();
    for (const inserter of inserters) {
        const source = registry.getEntityByIdOrThrow(inserter.source.entity_id);
        if (!Entity.isBelt(source)) continue;
        for (const lane of takenLanesOf(inserter, source.lanes.map(it => it.ingredient_name))) {
            const key = `${source.entity_id.id}:${lane}`;
            pushTo(takers, key, inserter.entity_id.id);
        }
    }
    for (const inserter of inserters) {
        const source = registry.getEntityByIdOrThrow(inserter.source.entity_id);
        if (!Entity.isBelt(source)) continue;
        const facts = inserter.belt_lane_facts;
        lines.set(inserter.entity_id.id, source.lanes.map((lane, index) => ({
            line_id: `${source.entity_id.id}:${index}`,
            speed: source.belt_speed / BeltSpeed.TRANSPORT_BELT * 8,
            stack_size: lane.stack_size,
            item: lane.ingredient_name,
            takers: takers.get(`${source.entity_id.id}:${index}`) ?? [],
            // a lane without an item has nothing that moves
            flows: lane.ingredient_name !== null && facts !== undefined && !isDeadEnd(facts[index]),
        })));
    }
    return lines;
}

/** The lane indexes a belt-fed inserter takes its stacks from: for each item it carries the nearest lane with it */
function takenLanesOf(inserter: Inserter, lane_items: readonly (ItemRef | null)[]): number[] {
    const [near, far] = (inserter.near_lane === 2 ? [1, 0] : [0, 1]).filter(index => {
        const item = lane_items[index];
        return item != null && (inserter.filtered_items.size === 0 || inserter.filtered_items.has(item));
    });
    return near === undefined ? [] : far === undefined || sameItem(lane_items[near]!, lane_items[far]!) ? [near] : [near, far];
}
