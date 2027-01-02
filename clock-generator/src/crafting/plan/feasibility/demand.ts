import { pushTo } from "../../../common/group-by";
import { ItemSet, ItemMap, sameItem, type ItemRef } from "../../../data/item-ref";
/**
 * The demand of the feasibility pass (P3 design 3.2): what a build must make, bring in and carry a second at its target,
 * as lower bounds, from its planner facts and graph alone. Every figure here is a true bound or a sum of them: a crafts
 * figure is never above what a clock must make, an amount never above what a cut must carry. Planned figures (shares,
 * swings per cycle, hands per window) are never read.
 *
 * - **Producers.** A recipe's machines (or a resource's drills) that make the same results from the same ingredients form
 *   one producer group; the split between them is the planner's.
 * - **Demands.** The target taken out of the build, each other product's rate, the target destroyed, and each
 *   group's inputs at its crafts. A demand is carried by its edges; it is fed from its roots, found by walking back from
 *   its edges through the ports that pass the item on: a producer group, a lane that brings the item from outside (at most
 *   its ceiling), or a source of no known bound (an infinity chest, a chest or lane nothing fills).
 * - **Crafts.** A demand whose roots are machines of one producer group and bounded lanes is charged to those machines,
 *   less what the lanes can bring. An input is charged so for each set of its consumer's machines: they must craft what
 *   the others cannot, whatever feeds those. Any other demand is charged to nobody (the split is the planner's, and the
 *   sums are checked on their own). A group is walked after every group that charges it; groups that charge each other in
 *   a loop are solved together as one exact linear system (as a loop of machines is in plan/balance.ts).
 *   Where the system is an M-matrix its solution is the least crafts the loop can run at; where it is not, and a
 *   certificate shows the loop cannot make what is asked of it, the loop is a trap (S3).
 */
import { laneRateOf } from "../../../config/setpoint-rate";
import Fraction, { fraction } from "../../../data-types/fraction";
import type { DrillNode, FactsRatio, MachineNode, PlannerFacts, PlannerNode } from "../../../data-types/planner-facts";
import type { GraphEdge, PlannerGraph } from "../../../data-types/planner-graph";
import { condense } from "../../../common/strong-components";
import { targetEdgesOf, type TargetEdges } from "./target-edges";

// ---------------------------------------------------------------------------------------------------------------------
// Exact arithmetic; null is a bound nobody knows, which never refuses
// ---------------------------------------------------------------------------------------------------------------------

export const ZERO = fraction(0);

export const exact = (ratio: FactsRatio): Fraction => fraction(ratio.numerator, ratio.denominator);

/** Whether `a` is strictly above `b` */
export const above = (a: Fraction, b: Fraction): boolean => a.subtract(b).get_numerator > 0;

export const larger = (a: Fraction, b: Fraction): Fraction => above(b, a) ? b : a;

/** `a` less `b`, or nothing where that is below zero */
export const less = (a: Fraction, b: Fraction): Fraction => above(a, b) ? a.subtract(b) : ZERO;

/** The sum, or null where any is null: a bound nobody knows makes the sum unknown */
export function sumOf(values: readonly (Fraction | null)[]): Fraction | null {
    let sum = ZERO;
    for (const value of values) {
        if (value === null) return null;
        sum = sum.add(value);
    }
    return sum;
}

/** The smaller, where null is no bound */
export const lowest = (a: Fraction | null, b: Fraction | null): Fraction | null => a === null ? b : b === null ? a : above(a, b) ? b : a;

// ---------------------------------------------------------------------------------------------------------------------
// The build as the pass reads it
// ---------------------------------------------------------------------------------------------------------------------

export type ProducerNode = MachineNode | DrillNode;

/** Machines (or drills) that make the same results from the same ingredients: the split between them is the planner's */
export interface ProducerGroup {
    readonly key: string;
    readonly kind: "machine" | "drill";
    readonly recipe: string;
    readonly members: readonly ProducerNode[];
    /** What a craft makes of each result with a positive yield, productivity as configured (A25) */
    readonly yields: ItemMap<Fraction>;
}

/** A demand's roots: where what it carries comes from */
export interface Roots {
    /** Producer groups, by key */
    readonly producers: ReadonlySet<string>;
    /** The machines (or drills) of those groups that it comes from, by key */
    readonly makers: ReadonlySet<string>;
    /** Lane ports that bring the item from outside, each at most its lane's ceiling */
    readonly lanes: ReadonlyMap<string, Fraction>;
    /** A source of no known bound: an infinity chest that gives the item, a chest or lane nothing fills */
    readonly unbounded: boolean;
}

export type DemandKind = "target" | "export" | "destroyed" | "input";

/** Something the build must carry a second at its target, as a lower bound */
export interface Demand {
    readonly key: string;
    readonly kind: DemandKind;
    readonly item: ItemRef;
    /** The group whose machines take it in ("input") */
    readonly consumer: string | null;
    /** Items a second; for an input, the consumer's crafts times what a craft takes */
    readonly amount: Fraction;
    /** The edges that carry it */
    readonly edges: readonly GraphEdge[];
    readonly roots: Roots;
    /** For an export, the belts it leaves on */
    readonly belts: readonly string[];
}

/** A loop that cannot make what is asked of it, whatever it crafts (S3): one row per group of the certificate */
export interface LoopTrap {
    readonly groups: readonly ProducerGroup[];
    readonly rows: readonly { readonly group: string; readonly item: ItemRef; readonly gives: Fraction; readonly takes: Fraction }[];
}

/** The graph and the facts, indexed */
export interface BuildView {
    readonly facts: PlannerFacts;
    readonly graph: PlannerGraph;
    readonly node: ReadonlyMap<string, PlannerNode>;
    /** The edges that carry an item (`lands_in` not null) */
    readonly carrying: readonly GraphEdge[];
    /** Carrying edges by the vertex they drop into */
    readonly into: ReadonlyMap<string, readonly GraphEdge[]>;
    /** Carrying edges by every vertex they take from */
    readonly out_of: ReadonlyMap<string, readonly GraphEdge[]>;
    readonly groups: readonly ProducerGroup[];
    readonly group_of: ReadonlyMap<string, ProducerGroup>;
    /** What takes the target out of the build */
    readonly target_edges: TargetEdges;
}

/** The node of a vertex: a machine or drill is its node, a port belongs to the node before its `#` */
export const nodeKeyOf = (vertex: string): string => vertex.split("#")[0];

/**
 * The results of a producer with a positive yield, in the recipe's order. What a craft makes is the facts' float, read
 * exactly; its rate a second is no better, as it can be a bounded-denominator approximation (advanced circuits' 2.75 a
 * craft at 1601/96 crafts a second is 40715535479657/887784090863 a second, not 17611/384): `refuses` (checks.ts)
 * allows for the floats' noise
 */
export function yieldsOf(node: ProducerNode): ItemMap<Fraction> {
    return new ItemMap<Fraction>(node.yield.results.filter(result => result.expected_per_craft > 0)
        .map(result => [result.item, fraction(result.expected_per_craft)]));
}

export function buildViewOf(facts: PlannerFacts, graph: PlannerGraph): BuildView {
    const node = new Map(facts.nodes.map(it => [it.key, it]));
    const carrying = graph.edges.filter(edge => edge.lands_in !== null);
    const into = new Map<string, GraphEdge[]>();
    const out_of = new Map<string, GraphEdge[]>();
    for (const edge of carrying) {
        pushTo(into, edge.to, edge);
        for (const from of edge.from_ports) pushTo(out_of, from, edge);
    }

    // producers grouped by what a craft takes and makes: two machines of one recipe at another productivity are two groups
    const by_signature = new Map<string, ProducerNode[]>();
    for (const it of facts.nodes) {
        if (it.kind !== "machine" && it.kind !== "drill") continue;
        const signature = JSON.stringify([it.kind, it.production.recipe_or_resource,
            it.production.inputs.map(input => [input.item, input.per_craft]),
            it.yield.results.map(result => [result.item, result.expected_per_craft])]);
        pushTo(by_signature, signature, it);
    }
    const named = new Map<string, number>();
    const groups: ProducerGroup[] = [...by_signature.values()].map(members => {
        const first = members[0];
        const base = `${first.kind}:${first.production.recipe_or_resource}`;
        const count = (named.get(base) ?? 0) + 1;
        named.set(base, count);
        return {
            key: count === 1 ? base : `${base}#${count}`,
            kind: first.kind,
            recipe: first.production.recipe_or_resource,
            members,
            yields: yieldsOf(first),
        };
    });
    const group_of = new Map(groups.flatMap(group => group.members.map(member => [member.key, group] as const)));
    const view = { facts, graph, node, carrying, into, out_of, groups, group_of };
    return { ...view, target_edges: targetEdgesOf(view) };
}

/**
 * What a craft of a machine takes of each item: its ingredients, and its fuel where the fuel is modelled and an edge
 * brings it (the facts: fuel comes by edge wherever an in-edge carries the machine's fuel item, whatever its `lands_in`)
 */
export function takesPerCraft(view: BuildView, member: ProducerNode): ItemMap<Fraction> {
    const takes = new ItemMap<Fraction>();
    const add = (item: ItemRef, amount: Fraction) => takes.set(item, (takes.get(item) ?? ZERO).add(amount));
    for (const input of member.production.inputs) {
        if (input.per_craft > 0) add(input.item, fraction(input.per_craft));
    }
    const fuel = member.energy.fuel;
    if (member.energy.fuel_modelled && fuel !== null && fuel.per_craft > 0 && (view.into.get(member.key) ?? []).some(edge => sameItem(edge.item, fuel.item))) {
        add(fuel.item, fraction(fuel.per_craft));
    }
    return takes;
}

// ---------------------------------------------------------------------------------------------------------------------
// Roots
// ---------------------------------------------------------------------------------------------------------------------

/** Whether a producer's result must leave by an edge: not a fluid, and not an item that can spoil in place. */
export function resultMustLeaveByEdge(node: ProducerNode, item: ItemRef): boolean {
    if (node.kind === "machine" && node.spoilage.items.some(it => sameItem(it.item, item))) return false;
    return !node.yield.results.some(result => sameItem(result.item, item) && result.product_kind === "fluid");
}

/** Whether a container node provides an unbounded constant supply of `item` (an infinity chest giving it). */
export function isConstantSupplyOf(node: PlannerNode | undefined, item: ItemRef | undefined): boolean {
    return node?.kind === "container" && node.storage.constant_supply
        && item !== undefined && node.storage.gives.some(entry => sameItem(entry, item));
}

/** Whether an item can appear in a node by spoiling: something it holds spoils into it, which no edge carries */
export function spoilsInto(node: PlannerNode, item: ItemRef): boolean {
    return node.kind !== "drill" && node.spoilage.items.some(it => sameItem(it.spoil_result, item));
}

/** Whether a lane brings an item from outside: it lists the item, and consumers outside do not empty it, by its rate or as an output lane of the target */
export function laneBrings(view: BuildView, node: PlannerNode, item: ItemRef): boolean {
    return node.kind === "lane" && sameItem(node.lane.item, item) && !(node.lane.export_per_second !== null && node.lane.export_per_second > 0)
        && !(sameItem(item, view.facts.target.item) && view.target_edges.taken_back_from.has(node.entity));
}

/** The roots of an item at a vertex: a producer, a lane from outside, or what feeds a port that passes it on */
export function rootsOf(view: BuildView, vertices: readonly string[], item: ItemRef): Roots {
    const producers = new Set<string>();
    const makers = new Set<string>();
    const lanes = new Map<string, Fraction>();
    let unbounded = false;
    const seen = new Set<string>();
    const walk = (vertex: string): void => {
        if (seen.has(vertex)) return;
        seen.add(vertex);
        const node = view.node.get(nodeKeyOf(vertex));
        if (node === undefined) {
            unbounded = true;
            return;
        }
        if (node.kind === "machine" || node.kind === "drill") {
            const group = view.group_of.get(node.key)!;
            if (group.yields.has(item)) {
                producers.add(group.key);
                makers.add(node.key);
            } else unbounded = true;
            return;
        }
        const fed = (view.into.get(vertex) ?? []).filter(edge => sameItem(edge.item, item));
        let outside = false;
        if (laneBrings(view, node, item)) {
            lanes.set(vertex, exact((node as Extract<PlannerNode, { kind: "lane" }>).lane.items_per_second_ceiling));
            outside = true;
        }
        if (isConstantSupplyOf(node, item)) {
            unbounded = true;
            outside = true;
        }
        // a chest or a lane nothing fills holds what nobody knows; what spoils there into the item adds what nobody knows
        if ((!outside && fed.length === 0) || spoilsInto(node, item)) unbounded = true;
        for (const edge of fed) edge.from_ports.forEach(walk);
    };
    vertices.forEach(walk);
    return { producers, makers, lanes, unbounded };
}

// ---------------------------------------------------------------------------------------------------------------------
// What a machine can make at most
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Whether an item an edge carries leaves the build or is used up: the edge is terminal, it drops into a machine (which
 * takes it in as an ingredient or fuel: `lands_in` is not null), or into a port it leaves from in turn
 */
export function leaks(view: BuildView, edge: GraphEdge, seen: Set<string>): boolean {
    if (edge.terminal !== null) return true;
    if (!edge.to.includes("#")) return true;
    if (seen.has(edge.to)) return false;
    seen.add(edge.to);
    return (view.out_of.get(edge.to) ?? []).some(out => sameItem(out.item, edge.item) && leaks(view, out, seen));
}

/** The most items a second edges carry: the sum of their ceilings; null where one has none (a placement, a null floor) */
export const ceilingOf = (edges: readonly GraphEdge[]): Fraction | null => sumOf(edges.map(edge => edge.ceiling === null ? null : exact(edge.ceiling)));

/** What limits one machine: its crafts a second, or the edges of one input or result */
export interface MachineLimit {
    readonly kind: "crafts" | "input" | "output";
    readonly item: ItemRef | null;
    readonly edges: readonly GraphEdge[];
    readonly per_craft: Fraction | null;
}

export interface MachineCapacity {
    readonly member: ProducerNode;
    readonly crafts: Fraction;
    readonly limit: MachineLimit;
}

/**
 * The most crafts a second a machine (or a drill) makes: the least of its crafts a second, each input's edges over what
 * a craft takes, and each result's edges out of it over what a craft makes. An edge into a port its item never leaves
 * carries nothing for good; a result that spoils is left out (it can leave as its spoil); a bound nobody knows is left out.
 */
function machineCapacityOf(view: BuildView, member: ProducerNode): MachineCapacity {
    let best: MachineCapacity = { member, crafts: exact(member.production.crafts_per_second), limit: { kind: "crafts", item: null, edges: [], per_craft: null } };
    const consider = (crafts: Fraction | null, limit: MachineLimit) => {
        if (crafts !== null && above(best.crafts, crafts)) best = { member, crafts, limit };
    };
    for (const [item, per_craft] of takesPerCraft(view, member)) {
        // what the machine holds may spoil into the input: it then comes without an edge
        if (spoilsInto(member, item)) continue;
        const edges = (view.into.get(member.key) ?? []).filter(edge => sameItem(edge.item, item));
        consider(ceilingOf(edges)?.divide(per_craft) ?? null, { kind: "input", item, edges, per_craft });
    }
    for (const [item, made] of view.group_of.get(member.key)!.yields) {
        if (!resultMustLeaveByEdge(member, item)) continue;
        const edges = (view.out_of.get(member.key) ?? []).filter(edge => sameItem(edge.item, item) && leaks(view, edge, new Set()));
        consider(ceilingOf(edges)?.divide(made) ?? null, { kind: "output", item, edges, per_craft: made });
    }
    return best;
}

/** The most crafts a second some machines of a group make together. Each fluid producer does one base craft per cycle: its rate is its peers' */
export function capacityOfMembers(capacities: ReadonlyMap<string, MachineCapacity>, group: ProducerGroup, members: readonly ProducerNode[]): Fraction {
    const crafts = (its: readonly ProducerNode[]) => its.map(member => capacities.get(member.key)!.crafts);
    return group.members[0].yield.results.some(result => result.product_kind === "fluid")
        ? crafts(group.members).reduce((a, b) => above(a, b) ? b : a).multiply(members.length)
        : crafts(members).reduce((sum, limit) => sum.add(limit), ZERO);
}

// ---------------------------------------------------------------------------------------------------------------------
// The destroyed target
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Whether every way a machine's result leaves it leads back into the machine: through the container it places into and the
 * inserters that take it out of there, as the ore voider's car (then every one it makes comes back)
 */
export function comesAllBack(view: BuildView, machine: string, item: ItemRef): boolean {
    const seen = new Set<string>();
    const back = (vertex: string): boolean => {
        if (seen.has(vertex)) return true;
        seen.add(vertex);
        const out = (view.out_of.get(vertex) ?? []).filter(edge => sameItem(edge.item, item));
        return out.length > 0 && out.every(edge => edge.terminal === null
            && (edge.to === machine || (edge.to.includes("#") && back(edge.to))));
    };
    return back(machine);
}

/** A machine that destroys the target, with what a craft uses of it and gives back into it */
export interface Destroyer {
    readonly member: MachineNode;
    readonly uses: Fraction;
    readonly gives_back: Fraction;
    /** The edges that bring the target in from outside */
    readonly edges: readonly GraphEdge[];
}

export function destroyersOf(view: BuildView): Destroyer[] {
    const target = view.facts.target;
    if (target.counts !== "destroyed") return [];
    const terminal = view.carrying.filter(edge => edge.terminal === "destroyed");
    return [...new Set(terminal.map(edge => edge.to))].map(key => {
        const member = view.node.get(key) as MachineNode;
        const uses = member.production.inputs.filter(input => sameItem(input.item, target.item)).reduce((sum, input) => sum.add(fraction(input.per_craft)), ZERO);
        const made = view.group_of.get(key)!.yields.get(target.item);
        return {
            member,
            uses,
            gives_back: made !== undefined && comesAllBack(view, key, target.item) ? made : ZERO,
            edges: terminal.filter(edge => edge.to === key),
        };
    });
}

/** What the machines that destroy the target can destroy of it a second together, in one copy: at full speed, less what comes back */
export function destroyedPerSecondOf(destroyers: readonly Destroyer[]): Fraction {
    return destroyers.reduce((sum, it) => sum.add(exact(it.member.production.crafts_per_second).multiply(it.uses.subtract(it.gives_back))), ZERO);
}

// ---------------------------------------------------------------------------------------------------------------------
// Demand and crafts
// ---------------------------------------------------------------------------------------------------------------------

/** Why a group must craft so much: so much of an item a second at so much a craft */
export interface CraftsBasis {
    readonly item: ItemRef;
    readonly per_second: Fraction;
    readonly per_craft: Fraction;
    /** "made": charged to it; "loop": made in a loop, some of it going back; "destroyed": the target it destroys */
    readonly how: "made" | "loop" | "destroyed";
}

/** What some machines of a group must craft a second between them: they alone can make something the build needs */
export interface PartNeed {
    readonly members: readonly ProducerNode[];
    readonly crafts: Fraction;
    readonly basis: CraftsBasis;
}

export interface DemandResult {
    readonly view: BuildView;
    /** The least crafts a second of each group, by key */
    readonly crafts: ReadonlyMap<string, Fraction>;
    /** Why, for each group with crafts above zero */
    readonly basis: ReadonlyMap<string, CraftsBasis>;
    /** What the machines of a part of a group must craft, by the group's key; the whole group is in `crafts` */
    readonly parts: ReadonlyMap<string, readonly PartNeed[]>;
    /** The most each machine (or drill) crafts, by its key */
    readonly capacities: ReadonlyMap<string, MachineCapacity>;
    /** What a craft of each group takes, at least, of each item (the least over its machines) */
    readonly takes: ReadonlyMap<string, ItemMap<Fraction>>;
    readonly demands: readonly Demand[];
    readonly destroyers: readonly Destroyer[];
    readonly loop_traps: readonly LoopTrap[];
}

/** A demand before its amount is known: a fixed amount, or an input of a group at so much a craft */
interface DemandSkeleton {
    readonly key: string;
    readonly kind: DemandKind;
    readonly item: ItemRef;
    readonly consumer: string | null;
    readonly fixed: Fraction | null;
    readonly per_craft: Fraction | null;
    readonly edges: readonly GraphEdge[];
    readonly roots: Roots;
    readonly belts: readonly string[];
}

/** A demand's charge to the machines of one producer group: what its takers need less what their lanes from outside can bring */
interface Charge {
    readonly item: ItemRef;
    readonly skeleton: DemandSkeleton;
    /** For an input, the consumer's machines that have no other supply */
    readonly takers: ReadonlySet<string>;
    /** The machines of the group that feed them */
    readonly makers: ReadonlySet<string>;
    /** What the lanes from outside can bring them */
    readonly lanes: Fraction;
}

/** Up to so many kinds of supply every set of them is charged; above it each kind alone and all together, a lower bound still */
const MOST_KINDS_IN_SETS = 6;

/** Every non-empty set of some kinds of supply that is charged */
function setsOf<T>(kinds: readonly T[]): T[][] {
    if (kinds.length > MOST_KINDS_IN_SETS) return [...kinds.map(kind => [kind]), [...kinds]];
    return kinds.reduce<T[][]>((sets, kind) => [...sets, ...sets.map(set => [...set, kind])], [[]]).slice(1);
}

/** The charges of a demand to a producer group, one for each set of its takers that only the group and bounded lanes feed */
function chargesTo(view: BuildView, skeleton: DemandSkeleton, producer: string): Charge[] {
    if (skeleton.kind === "destroyed" || !skeleton.roots.producers.has(producer)) return [];
    const kinds = new Map<string, { takers: string[]; roots: Roots }>();
    const consumer = view.groups.find(group => group.key === skeleton.consumer);
    if (consumer === undefined) kinds.set("", { takers: [], roots: skeleton.roots });
    for (const { key } of consumer?.members ?? []) {
        const roots = rootsOf(view, skeleton.edges.filter(edge => edge.to === key).flatMap(edge => edge.from_ports), skeleton.item);
        const signature = JSON.stringify([[...roots.makers].sort(), [...roots.lanes.keys()].sort(), roots.unbounded]);
        const kind = kinds.get(signature);
        if (kind === undefined) kinds.set(signature, { takers: [key], roots });
        else kind.takers.push(key);
    }
    const only = [...kinds.values()].filter(({ roots }) => !roots.unbounded && [...roots.producers].every(key => key === producer));
    return setsOf(only).map(set => ({
        item: skeleton.item,
        skeleton,
        takers: new Set(set.flatMap(kind => kind.takers)),
        makers: new Set(set.flatMap(kind => [...kind.roots.makers])),
        lanes: sumOf([...new Map(set.flatMap(kind => [...kind.roots.lanes])).values()])!,
    })).filter(charge => charge.makers.size > 0);
}

/** A product beside the target that the pass holds to its rate */
export interface BuildExport {
    readonly item: ItemRef;
    /** What one copy must deliver of it a second, on all its belts together */
    readonly per_copy: Fraction;
    /** The belts it leaves on, each with what the lanes of that belt state */
    readonly belts: readonly { readonly belt: string; readonly per_second: Fraction }[];
    readonly edges: readonly GraphEdge[];
}

/**
 * Source of truth: the other products of the build (`setpointsOf`) that the pass holds to their rates. A co-product is left
 * out: every machine that it comes from makes the target too, and an output inserter of the target also carries it. The checks
 * of a clock hold it to its rate and name the belt that runs short, but the build has a clock at its target.
 */
export function exportsOf(view: BuildView): BuildExport[] {
    const { facts, carrying } = view;
    const { target } = facts;
    const outputs = new Set(view.target_edges.edges.map(edge => edge.entity));
    return (facts.other_targets ?? []).flatMap(({ item, per_copy }) => {
        const edges = carrying.filter(edge => edge.terminal === "export-lane" && sameItem(edge.item, item));
        const makers = [...rootsOf(view, edges.flatMap(edge => edge.from_ports), item).makers];
        if (edges.some(edge => outputs.has(edge.entity)) && makers.every(key => view.group_of.get(key)!.yields.has(target.item))) return [];
        const filled = new Set(edges.map(edge => view.node.get(nodeKeyOf(edge.to))?.entity));
        const belts = new Map<string, Fraction>();
        for (const node of facts.nodes) {
            if (node.kind !== "lane" || !filled.has(node.entity) || !sameItem(node.lane.item, item) || !(node.lane.export_per_second !== null && node.lane.export_per_second > 0)) continue;
            belts.set(node.entity, (belts.get(node.entity) ?? ZERO).add(laneRateOf(node.lane.export_per_second)));
        }
        return [{ item, per_copy: exact(per_copy), belts: [...belts].map(([belt, per_second]) => ({ belt, per_second })), edges }];
    });
}

function skeletonsOf(view: BuildView, takes: ReadonlyMap<string, ItemMap<Fraction>>): DemandSkeleton[] {
    const { facts, carrying } = view;
    const target = facts.target;
    const skeletons: DemandSkeleton[] = [];
    // a demand nothing carries is left out; a target that nothing takes out of the build is too: it is refused where it is
    // today (missing coverage, a target that all goes back into its machine), or the simulator finds its chest full
    const add = (skeleton: Omit<DemandSkeleton, "roots">) => {
        if (skeleton.edges.length === 0) return;
        skeletons.push({ ...skeleton, roots: rootsOf(view, skeleton.edges.flatMap(edge => edge.from_ports), skeleton.item) });
    };

    if (target.counts === "made") {
        add({ key: "target", kind: "target", item: target.item, consumer: null, fixed: exact(target.per_copy), per_craft: null, belts: [],
            edges: view.target_edges.edges });
    } else {
        add({ key: "destroyed", kind: "destroyed", item: target.item, consumer: null, fixed: exact(target.per_copy), per_craft: null, belts: [],
            edges: carrying.filter(edge => edge.terminal === "destroyed") });
    }

    exportsOf(view).forEach(({ item, per_copy, belts, edges }, index) =>
        add({ key: `export:${index + 1}`, kind: "export", item, consumer: null, fixed: per_copy, per_craft: null, belts: belts.map(it => it.belt), edges }));

    // a machine's input that something it holds spoils into can come without an edge: no demand on the edges (a lower bound)
    for (const group of view.groups) {
        const members = new Set(group.members.map(member => member.key));
        let index = 0;
        for (const [item, per_craft] of takes.get(group.key)!) {
            index++;
            if (group.members.some(member => spoilsInto(member, item))) continue;
            add({ key: `input:${group.key}#${index}`, kind: "input", item, consumer: group.key, fixed: null, per_craft, belts: [],
                edges: carrying.filter(edge => members.has(edge.to) && sameItem(edge.item, item)) });
        }
    }
    return skeletons;
}

/** The least of what a craft of each member of a group takes of each item */
function groupTakes(view: BuildView, group: ProducerGroup): ItemMap<Fraction> {
    const per_member = group.members.map(member => takesPerCraft(view, member));
    const items = new ItemSet(per_member.flatMap(takes => [...takes.keys()]));
    return new ItemMap([...items].map(item => [item, per_member.map(takes => takes.get(item) ?? ZERO).reduce((a, b) => above(a, b) ? b : a)] as const)
        .filter(([, amount]) => amount.get_numerator > 0));
}

/**
 * Solves `matrix x = rhs` by Gaussian elimination without row exchanges, or gives the first step whose pivot is not
 * above zero. For a Z-matrix (no positive entry off the diagonal) every pivot is above zero exactly where it is a
 * nonsingular M-matrix, and the solution is then the least x >= 0 with `matrix x >= rhs`.
 */
function solveWithoutExchanges(matrix: Fraction[][], rhs: Fraction[]): { solution: Fraction[] } | { failed_at: number } {
    const n = rhs.length;
    const rows = matrix.map((row, at) => [...row, rhs[at]]);
    for (let column = 0; column < n; column++) {
        const pivot = rows[column][column];
        if (!(pivot.get_numerator > 0)) return { failed_at: column };
        for (let row = column + 1; row < n; row++) {
            const factor = rows[row][column].divide(pivot);
            if (factor.get_numerator === 0) continue;
            rows[row] = rows[row].map((value, at) => value.subtract(rows[column][at].multiply(factor)));
        }
    }
    const solution: Fraction[] = new Array(n).fill(ZERO);
    for (let row = n - 1; row >= 0; row--) {
        let value = rows[row][n];
        for (let column = row + 1; column < n; column++) value = value.subtract(rows[row][column].multiply(solution[column]));
        solution[row] = value.divide(rows[row][row]);
    }
    return { solution };
}

/**
 * A certificate that `matrix x >= rhs` has no x >= 0, from the first leading block of a Z-matrix that is not an
 * M-matrix: z >= 0 with z^T matrix <= 0 and z^T rhs > 0. Checked here entry by entry, so it holds whatever led to it.
 */
function infeasibilityCertificate(matrix: Fraction[][], rhs: Fraction[], at: number): Fraction[] | null {
    const n = rhs.length;
    // z over the first `at` rows solves z^T M[<at, <at] = -M[at, <at]; z[at] = 1; z is zero after it
    const z: Fraction[] = new Array(n).fill(ZERO);
    z[at] = fraction(1);
    if (at > 0) {
        const block = Array.from({ length: at }, (_, row) => Array.from({ length: at }, (_, column) => matrix[column][row]));
        const right = Array.from({ length: at }, (_, row) => ZERO.subtract(matrix[at][row]));
        const solved = solveWithoutExchanges(block, right);
        if (!("solution" in solved)) return null;
        solved.solution.forEach((value, row) => { z[row] = value; });
    }
    if (z.some(value => value.get_numerator < 0)) return null;
    for (let column = 0; column < n; column++) {
        const product = z.reduce((sum, value, row) => sum.add(value.multiply(matrix[row][column])), ZERO);
        if (product.get_numerator > 0) return null;
    }
    const asked = z.reduce((sum, value, row) => sum.add(value.multiply(rhs[row])), ZERO);
    return asked.get_numerator > 0 ? z : null;
}

/**
 * The demand of a build at its target (P3 3.2): the least crafts of every producer group, and every demand with its
 * amount and roots. Reads the graph's order and loops, the facts' yields, ingredients, fuel by edge, lanes and target.
 */
export function demandOf(facts: PlannerFacts, graph: PlannerGraph): DemandResult {
    const view = buildViewOf(facts, graph);
    const takes = new Map(view.groups.map(group => [group.key, groupTakes(view, group)]));
    const skeletons = skeletonsOf(view, takes);
    const crafts = new Map(view.groups.map(group => [group.key, ZERO]));

    const basis = new Map<string, CraftsBasis>();
    const target_yield = new Map(view.groups.filter(group => facts.target.counts === "made" && group.members[0].yield.results
        .some(result => sameItem(result.item, facts.target.item) && result.product_kind === "fluid"))
        .map(group => [group.key, group.yields.get(facts.target.item)!.multiply(group.members.length)] as const));
    const total_fluid = sumOf([...target_yield.values()])!;

    // the destroyed target: its one destroying group crafts at least the target over the most a craft destroys
    const destroyers = destroyersOf(view);
    const destroyed = new Map<string, CraftsBasis>();
    const destroying = new Set(destroyers.map(it => view.group_of.get(it.member.key)!.key));
    if (destroying.size === 1) {
        const net = destroyers.map(it => it.uses.subtract(it.gives_back)).reduce(larger);
        if (net.get_numerator > 0) {
            destroyed.set([...destroying][0], { item: facts.target.item, per_second: exact(facts.target.per_copy), per_craft: net, how: "destroyed" });
        }
    }

    // each group's charges, those of one demand together: only the largest of them counts
    const charges = new Map(view.groups.map(group => [group.key, skeletons
        .map(skeleton => chargesTo(view, skeleton, group.key)).filter(of => of.length > 0)] as const));
    // the sets of a group's machines that something comes from alone, but for the whole group
    const part_makers = new Map(view.groups.map(group => {
        const sets = new Map(charges.get(group.key)!.flat().map(({ makers }) => [[...makers].sort().join(), makers] as const));
        return [group.key, [...sets.values()].filter(makers => makers.size < group.members.length)] as const;
    }));
    const parts = new Map<string, readonly PartNeed[]>();
    const capacities = new Map(view.groups.flatMap(group => group.members).map(member => [member.key, machineCapacityOf(view, member)] as const));

    /**
     * What the takers of a charge must craft: what the group, or a part of it, must craft and its other machines cannot.
     * Some of the group are charged no more than they can craft: past that they are too slow themselves, not their supplier
     */
    const craftsOfTakers = (consumer: string, takers: ReadonlySet<string>): Fraction => {
        const group = view.groups.find(it => it.key === consumer)!;
        const most = [{ members: group.members, crafts: crafts.get(consumer)! }, ...parts.get(consumer) ?? []]
            .map(need => less(need.crafts, capacityOfMembers(capacities, group, need.members.filter(member => !takers.has(member.key)))))
            .reduce(larger);
        return takers.size === group.members.length ? most
            : lowest(most, capacityOfMembers(capacities, group, group.members.filter(member => takers.has(member.key))))!;
    };
    const chargeOf = ({ skeleton, takers, lanes }: Charge): Fraction =>
        less(skeleton.fixed ?? craftsOfTakers(skeleton.consumer!, takers).multiply(skeleton.per_craft!), lanes);

    // units: the groups that charge each other in a loop are solved together, after every group that charges one of them
    const { components, order } = condense(view.groups.map(group => group.key), [...charges].flatMap(([from, of]) =>
        of.flatMap(([{ skeleton }]) => skeleton.consumer === null ? [] : [{ from, to: skeleton.consumer }])));
    const ordered = [...order].reverse().map(at => components[at].map(key => view.groups.find(group => group.key === key)!));

    const amountOf = (skeleton: DemandSkeleton): Fraction =>
        skeleton.fixed ?? crafts.get(skeleton.consumer!)!.multiply(skeleton.per_craft!);
    const craftsOf = (it: CraftsBasis | null): Fraction => it === null ? ZERO : it.per_second.divide(it.per_craft);
    const loop_traps: LoopTrap[] = [];
    for (const unit of ordered) {
        const unit_keys = new Set(unit.map(group => group.key));
        const isInside = ({ consumer }: DemandSkeleton) => consumer !== null && unit_keys.has(consumer);
        /** What some machines of a group are charged a second of each item, by the groups of the unit too or not */
        const chargedTo = (group: ProducerGroup, makers: ReadonlySet<string> | null, inside: boolean): ItemMap<Fraction> => {
            const items = new ItemMap<Fraction>();
            for (const of of charges.get(group.key)!) {
                if (!inside && isInside(of[0].skeleton)) continue;
                const most = of.filter(charge => makers === null || [...charge.makers].every(key => makers.has(key))).map(chargeOf).reduce(larger, ZERO);
                items.set(of[0].item, (items.get(of[0].item) ?? ZERO).add(most));
            }
            return items;
        };
        const mostCrafts = (group: ProducerGroup, charged: ItemMap<Fraction>, start: CraftsBasis | null): CraftsBasis | null => {
            let best = start;
            for (const [item, made] of group.yields) {
                const per_second = charged.get(item) ?? ZERO;
                if (above(per_second.divide(made), craftsOf(best))) best = { item, per_second, per_craft: made, how: "made" };
            }
            return best;
        };
        // what a group must craft for what it is charged, and the target it destroys
        const direct = (group: ProducerGroup, inside = false): CraftsBasis | null => {
            const fluid = target_yield.get(group.key);
            return mostCrafts(group, chargedTo(group, null, inside), fluid === undefined ? destroyed.get(group.key) ?? null : {
                item: facts.target.item,
                per_second: exact(facts.target.per_copy).multiply(fluid).divide(total_fluid),
                per_craft: group.yields.get(facts.target.item)!,
                how: "made",
            });
        };
        const directParts = (group: ProducerGroup, inside = false): PartNeed[] => part_makers.get(group.key)!.flatMap(makers => {
            const need = mostCrafts(group, chargedTo(group, makers, inside), null);
            return need === null ? [] : [{ members: group.members.filter(member => makers.has(member.key)), crafts: craftsOf(need), basis: need }];
        });
        const settle = (group: ProducerGroup, it: CraftsBasis | null) => {
            crafts.set(group.key, craftsOf(it));
            if (it !== null) basis.set(group.key, it);
        };
        for (const group of unit) parts.set(group.key, directParts(group));
        // the coefficients of the unit's own inputs charged to it whole and with no lane from outside (a lane, or a machine
        // with another supply, makes the charge no longer linear: left out here, a lower bound)
        const coefficient = new Map<string, ItemMap<Map<string, Fraction>>>();
        for (const group of unit) {
            for (const { item, skeleton, takers, lanes } of charges.get(group.key)!.flat()) {
                if (!isInside(skeleton) || lanes.get_numerator > 0) continue;
                const consumer = skeleton.consumer!;
                if (takers.size < view.groups.find(it => it.key === consumer)!.members.length) continue;
                const items = coefficient.get(group.key) ?? new ItemMap<Map<string, Fraction>>();
                const consumers = items.get(item) ?? new Map<string, Fraction>();
                consumers.set(consumer, (consumers.get(consumer) ?? ZERO).add(skeleton.per_craft!));
                items.set(item, consumers);
                coefficient.set(group.key, items);
            }
        }
        const looping = unit.map(group => [...group.yields.keys()].find(item =>
            coefficient.get(group.key)?.has(item) === true) ?? null);

        // one row a group: made - taken inside the unit >= charged from outside, of its looping item; a group with none
        // is held at what it is charged directly
        const matrix = unit.map((group, row) => unit.map((other, column) => {
            const item = looping[row];
            if (item === null) return fraction(row === column ? 1 : 0);
            const taken = coefficient.get(group.key)?.get(item)?.get(other.key) ?? ZERO;
            return (row === column ? group.yields.get(item)! : ZERO).subtract(taken);
        }));
        const rhs = unit.map((group, row) => looping[row] === null ? craftsOf(direct(group)) : chargedTo(group, null, false).get(looping[row]!) ?? ZERO);
        const solved = solveWithoutExchanges(matrix, rhs);
        if ("solution" in solved) {
            unit.forEach((group, row) => {
                const item = looping[row];
                const solution = solved.solution[row];
                const alone = direct(group);
                if (item === null || !above(solution, craftsOf(alone))) settle(group, alone);
                else settle(group, { item, per_second: solution.multiply(group.yields.get(item)!), per_craft: group.yields.get(item)!, how: "loop" });
            });
            // the charges left out of the system, once for each step from group to group: every round is a lower bound
            for (let round = 1; round < unit.length; round++) {
                const next = unit.map(group => ({ group, whole: direct(group, true), of_parts: directParts(group, true) }));
                next.forEach(({ group, whole, of_parts }, row) => {
                    parts.set(group.key, of_parts);
                    if (whole === null || !above(craftsOf(whole), crafts.get(group.key)!)) return;
                    settle(group, sameItem(whole.item, looping[row]) ? { ...whole, how: "loop" } : whole);
                });
            }
            continue;
        }
        const certificate = infeasibilityCertificate(matrix, rhs, solved.failed_at);
        if (certificate !== null) {
            const rows = unit.flatMap((group, row) => certificate[row].get_numerator > 0 && looping[row] !== null ? [{
                group: group.key,
                item: looping[row]!,
                gives: group.yields.get(looping[row]!)!,
                takes: unit.reduce((sum, other) => sum.add(coefficient.get(group.key)?.get(looping[row]!)?.get(other.key) ?? ZERO), ZERO),
            }] : []);
            loop_traps.push({ groups: unit.filter(group => rows.some(row => row.group === group.key)), rows });
        }
        // no sound least solution: what each group is charged from outside, over its yield, is still a lower bound
        unit.forEach(group => settle(group, direct(group)));
    }

    const demands: Demand[] = skeletons.map(skeleton => ({
        key: skeleton.key, kind: skeleton.kind, item: skeleton.item, consumer: skeleton.consumer, amount: amountOf(skeleton),
        edges: skeleton.edges, roots: skeleton.roots, belts: skeleton.belts,
    }));
    return { view, crafts, basis, parts, capacities, takes, demands, destroyers, loop_traps };
}
