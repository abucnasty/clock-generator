import { outputBeltsOf } from "../../../config/output-belts";
import { sameItem } from "../../../data/item-ref";
import type { GraphEdge } from "../../../data-types/planner-graph";
import type { BuildView } from "./demand";

/** The edges that take the target out of the build */
export interface TargetEdges {
    /** In the order of the graph's edges */
    readonly edges: readonly GraphEdge[];
    /**
     * The belts that the target leaves on and the build takes some of it back from, and that state no supply of it: what is taken
     * back is what the build makes
     */
    readonly taken_back_from: ReadonlySet<string>;
}

const nodeOf = (vertex: string): string => vertex.split("#")[0];

/**
 * Source of truth: the edges that take a target that counts what is made out of the build. They are the terminal ones, and the
 * drops of the target's output inserters onto an output belt that the build takes the target back from. The graph has those drops as
 * inner ones, as the planner reads them. The output belts are those of every other product (`outputBeltsOf`).
 */
export function targetEdgesOf({ facts, node, carrying, into, out_of, group_of }: Omit<BuildView, "target_edges">): TargetEdges {
    const { target } = facts;
    if (target.counts !== "made") return { edges: [], taken_back_from: new Set() };
    const of_target = carrying.filter(edge => sameItem(edge.item, target.item));
    const isTerminal = (edge: GraphEdge) => edge.terminal !== null && edge.terminal !== "destroyed";
    const sinkOf = (edge: GraphEdge) => node.get(nodeOf(edge.to));
    const isMaker = (vertex: string) => group_of.get(vertex)?.yields.has(target.item) === true;
    // an output inserter takes from a machine that makes the target, or from a container that such a machine's inserters fill
    const isOutput = (edge: GraphEdge) => edge.from_ports.some(from => isMaker(from) || (node.get(nodeOf(from))?.kind === "container"
        && (into.get(from) ?? []).some(fill => sameItem(fill.item, target.item) && fill.from_ports.some(isMaker))));
    const drops = of_target.filter(edge => sinkOf(edge)?.kind === "lane" && isOutput(edge));
    const beltOf = (edge: GraphEdge) => sinkOf(edge)!.entity;
    const leaves_elsewhere = of_target.some(edge => isTerminal(edge) || (sinkOf(edge)?.kind === "container" && !out_of.has(edge.to)));
    const endless = new Set((facts.endless_target_lanes ?? []).map(lane => node.get(lane)!.entity));
    const outputs = outputBeltsOf([...new Set(drops.map(beltOf))], belt => drops.some(edge => !isTerminal(edge) && beltOf(edge) === belt),
        belt => endless.has(belt), leaves_elsewhere);
    const taken_back = drops.filter(edge => !isTerminal(edge) && outputs.includes(beltOf(edge)));
    const supplied = new Set((facts.supplied_target_lanes ?? []).map(lane => node.get(lane)!.entity));
    return { edges: of_target.filter(edge => isTerminal(edge) || taken_back.includes(edge)),
        taken_back_from: new Set(taken_back.map(beltOf).filter(belt => !supplied.has(belt))) };
}
