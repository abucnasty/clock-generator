/**
 * The inserters of a ring of containers and belts that pass an item around: which of them only bring back what the ring
 * gave. The balance (balance.ts) gives these no share.
 */
import { sameItem, type ItemMap, type ItemRef } from "../../data/item-ref";
import type { PlannerNode } from "../../data-types/planner-facts";
import type { GraphEdge } from "../../data-types/planner-graph";
import { nodeKeyOf } from "./feasibility/demand";

/** What fills what in a build */
export interface FillerView {
    readonly node: ReadonlyMap<string, PlannerNode>;
    /** Every edge of an inserter or placer, by entity, in edge order */
    readonly edges_of: ReadonlyMap<string, readonly GraphEdge[]>;
    /** Inserter and placement edges by the node they drop into (a lane's belt for a lane), in edge order */
    readonly into: ReadonlyMap<string, readonly GraphEdge[]>;
    /** By inserter: the inserters that can feed its pickup through splitters, by item */
    readonly splitter_feeders: ReadonlyMap<string, ItemMap<readonly string[]>>;
}

/** The place an inserter takes from: its machine or container, or for a lane the belt */
export function sourceOf(view: FillerView, entity: string): { readonly kind: PlannerNode["kind"]; readonly place: string } | undefined {
    const source = view.node.get(nodeKeyOf(view.edges_of.get(entity)![0].from));
    return source && { kind: source.kind, place: source.kind === "lane" ? source.entity : source.key };
}

/**
 * Whether an inserter can bring the item from somewhere other than the places in `path`: from a machine, a drill, or a
 * container or belt that nothing in the build fills with it
 */
function bringsFromElsewhere(view: FillerView, entity: string, item: ItemRef, path: readonly string[]): boolean {
    const passed = new Set(path);
    const inserters = [entity];
    for (const inserter of inserters) {
        const source = sourceOf(view, inserter);
        if (source === undefined || source.kind === "machine") return true;
        if (passed.has(source.place)) continue;
        passed.add(source.place);
        const into = (view.into.get(source.place) ?? []).filter(edge => sameItem(edge.item, item));
        const through_splitters = view.splitter_feeders.get(inserter)?.get(item) ?? [];
        if (into.some(edge => edge.via === "placement") || into.length + through_splitters.length === 0) return true;
        inserters.push(...into.map(edge => edge.entity), ...through_splitters);
    }
    return false;
}

/**
 * Of the inserters that fill the last place of `path` with the item, those that have no share, because they only bring
 * back what the places of `path` gave. A belt that nothing else fills has the item from outside the build. A container
 * that nothing else fills still gets it from the inserters that take from a place not in `path`.
 */
export function ringClosersOf(view: FillerView, fillers: readonly string[], item: ItemRef, path: readonly string[]): readonly string[] {
    const closers = fillers.filter(filler => !bringsFromElsewhere(view, filler, item, path));
    const place = path[path.length - 1];
    const is_filled = closers.length < fillers.length || view.node.get(place)?.kind !== "container"
        || (view.into.get(place) ?? []).some(edge => edge.via === "placement" && sameItem(edge.item, item));
    return is_filled ? closers : closers.filter(filler => path.includes(sourceOf(view, filler)!.place));
}
