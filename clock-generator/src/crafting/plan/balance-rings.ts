/**
 * The inserters of a ring of containers and belts that pass an item around: which of them only bring back what the ring
 * gave. The balance (balance.ts) gives these no share.
 */
import { pushTo } from "../../common/group-by";
import { ItemMap, sameItem, type ItemRef } from "../../data/item-ref";
import type { PlannerFacts, PlannerNode } from "../../data-types/planner-facts";
import type { GraphEdge, PlannerGraph } from "../../data-types/planner-graph";
import { isConstantSupplyOf, nodeKeyOf } from "./feasibility/demand";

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

/** The node an edge drops into, or for a lane its belt: a belt's fillers fill it whatever lane they drop on */
function sinkOf(view: Pick<FillerView, "node">, edge: GraphEdge): string {
    const node = view.node.get(nodeKeyOf(edge.to))!;
    return node.kind === "lane" ? node.entity : node.key;
}

export function fillerViewOf(facts: PlannerFacts, graph: PlannerGraph): FillerView {
    const node = new Map(facts.nodes.map(it => [it.key, it]));
    const edges_of = new Map<string, GraphEdge[]>();
    const into = new Map<string, GraphEdge[]>();
    for (const edge of graph.edges) {
        pushTo(edges_of, edge.entity, edge);
        pushTo(into, sinkOf({ node }, edge), edge);
    }
    const splitter_feeders = new Map<string, ItemMap<readonly string[]>>();
    for (const edge of facts.edges) {
        if (edge.via !== "inserter" || edge.splitter_feeders === undefined) continue;
        const items = splitter_feeders.get(edge.entity) ?? new ItemMap<readonly string[]>();
        items.set(edge.item, edge.splitter_feeders);
        splitter_feeders.set(edge.entity, items);
    }
    return { node, edges_of, into, splitter_feeders };
}

/** The place an inserter takes from: its machine or container, or for a lane the belt */
export function sourceOf(view: FillerView, entity: string): { readonly kind: PlannerNode["kind"]; readonly place: string } | undefined {
    const source = view.node.get(nodeKeyOf(view.edges_of.get(entity)![0].from));
    return source && { kind: source.kind, place: source.kind === "lane" ? source.entity : source.key };
}

/** The inserters that bring an item to a belt pickup through a splitter */
const splitterFeedersOf = (view: FillerView, entity: string, item: ItemRef): readonly string[] =>
    (view.splitter_feeders.get(entity)?.get(item) ?? []).filter(filler => view.edges_of.get(filler)?.some(edge => sameItem(edge.item, item)));

/**
 * What an inserter takes from, as a step of a path: its container or belt. A pickup that inserters feed through a splitter
 * is a step of its own, as it gets items that the other pickups of its belt do not.
 */
export function stepOf(view: FillerView, entity: string): string | undefined {
    const is_fed = [...view.splitter_feeders.get(entity)?.keys() ?? []].some(item => splitterFeedersOf(view, entity, item).length > 0);
    return is_fed ? entity : sourceOf(view, entity)?.place;
}

/**
 * Whether all that an inserter can bring of the item comes from the places in `path`: none from a machine, a drill, an
 * infinity chest that gives it, or a container or belt that nothing in the build fills with it
 */
function onlyBringsBack(view: FillerView, entity: string, item: ItemRef, path: readonly string[]): boolean {
    const passed = new Set(path);
    const places = new Set(path.map(step => view.edges_of.has(step) ? sourceOf(view, step)?.place : step));
    const inserters = [entity];
    let comes_back = false;
    for (const inserter of inserters) {
        const source = sourceOf(view, inserter);
        if (source === undefined || source.kind === "machine") return false;
        const step = stepOf(view, inserter)!;
        comes_back ||= places.has(source.place);
        if (passed.has(step)) continue;
        passed.add(step);
        if (isConstantSupplyOf(view.node.get(source.place), item)) return false;
        const into = (view.into.get(source.place) ?? []).filter(edge => sameItem(edge.item, item));
        const through_splitters = splitterFeedersOf(view, inserter, item);
        if (into.some(edge => edge.via === "placement") || into.length + through_splitters.length === 0) return false;
        inserters.push(...into.map(edge => edge.entity), ...through_splitters);
    }
    return comes_back;
}

/**
 * Of the inserters that fill the last place of `path` with the item, those that have no share, because they only bring
 * back what the places of `path` gave. A belt that nothing else fills has the item from outside the build. A container
 * that nothing else fills, and that is no infinity chest that gives it, still gets it from the inserters that take from a
 * place not in `path`.
 */
export function ringClosersOf(view: FillerView, fillers: readonly string[], item: ItemRef, path: readonly string[]): readonly string[] {
    const closers = fillers.filter(filler => onlyBringsBack(view, filler, item, path));
    const place = path[path.length - 1];
    const is_filled = closers.length < fillers.length || view.node.get(place)?.kind !== "container" || isConstantSupplyOf(view.node.get(place), item)
        || (view.into.get(place) ?? []).some(edge => edge.via === "placement" && sameItem(edge.item, item));
    return is_filled ? closers : closers.filter(filler => path.includes(stepOf(view, filler)!));
}

/** Whether an item that an inserter drops can come back to the place it takes from, by way of other inserters */
export function isInRing(facts: PlannerFacts, graph: PlannerGraph, inserter: string): boolean {
    const view = fillerViewOf(facts, graph);
    return (view.edges_of.get(inserter) ?? []).some(({ item }) => {
        const before = new Set([inserter]);
        for (const entity of before) {
            const source = sourceOf(view, entity);
            if (source === undefined || source.kind === "machine") continue;
            const fillers = (view.into.get(source.place) ?? []).filter(edge => edge.via === "inserter" && sameItem(edge.item, item)).map(edge => edge.entity);
            for (const filler of [...fillers, ...splitterFeedersOf(view, entity, item)]) {
                if (filler === inserter) return true;
                before.add(filler);
            }
        }
        return false;
    });
}
