/**
 * What the seed of the balance (balance.ts) lists in full, and where the others that supply the item share only what that
 * leaves
 */
import { itemLabel, sameItem, type ItemRef } from "../../data/item-ref";
import type { BalancedTransfer } from "./balance";
import type { FillerView } from "./balance-rings";
import { nodeKeyOf } from "./feasibility/demand";

export interface SeededView extends FillerView {
    /** Whether the target counts an item destroyed: what `listed_output` brings is set then, and the others share the rest */
    readonly destroyed: boolean;
    /**
     * What the seed has listed in full, by item: for a made target its takers and feeders, set while the export belts are
     * filled, and for a destroyed one the takers of its results
     */
    readonly listed_output?: readonly { readonly item: ItemRef; readonly takers: readonly string[] }[];
}

/** Whether the seed has already listed all that an inserter moves of an item (of any, where none is named) on its way out of the build */
export const isListedOutput = ({ listed_output = [] }: SeededView, entity: string, item?: ItemRef): boolean =>
    listed_output.some(listed => (item === undefined || sameItem(listed.item, item)) && listed.takers.includes(entity));

const isInfinityChest = (view: SeededView, place: string): boolean => {
    const node = view.node.get(place);
    return node?.kind === "container" && node.storage.constant_supply;
};

/**
 * Whether the others that supply an item to a place share only what the listed inserters leave: in a container for a
 * destroyed target, but not in an infinity chest, nor where one that nothing takes the item from again removes it, since no
 * plan says how much that is
 */
export function sharesRest(view: SeededView, place: string, item: ItemRef): boolean {
    if (!view.destroyed || view.node.get(place)?.kind !== "container" || isInfinityChest(view, place)) return false;
    const takenTo = (from: string) => [...view.edges_of.values()].flat()
        .filter(edge => edge.via === "inserter" && nodeKeyOf(edge.from) === from && sameItem(edge.item, item)).map(edge => nodeKeyOf(edge.to));
    return !takenTo(place).some(sink => isInfinityChest(view, sink) && takenTo(sink).length === 0);
}

/** Refuses a build where the listed inserters bring all that is taken out of a container, so another one has no share */
export function assertSomethingToBring(view: SeededView, transfers: readonly BalancedTransfer[]): void {
    for (const { entity, items } of transfers) {
        const place = nodeKeyOf(view.edges_of.get(entity)![0].to);
        const none = items.find(({ item, count: hands }) => !(hands.get_numerator > 0) && sharesRest(view, place, item)
            && (view.into.get(place) ?? []).some(edge => sameItem(edge.item, item) && isListedOutput(view, edge.entity, item)));
        if (none === undefined) continue;
        const inserter = entity.replace("inserter:", ""), item = itemLabel(none.item);
        throw new Error(`Inserter ${inserter} has nothing to bring into ${place}: the results that other inserters put there already cover all the ${item} that is taken out. `
            + `Take more ${item} out or remove inserter ${inserter}.`);
    }
}
