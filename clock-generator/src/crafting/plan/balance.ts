import { itemLabel, ItemMap, ItemSet, sameItem, type ItemRef } from "../../data/item-ref";
/**
 * The demand of a crafting cycle as balance equations over the planner graph (synchronous dataflow's `Γq = 0`): what
 * every inserter and drill moves a cycle, and what every machine makes, for the hands a cycle the target's own edges
 * move (the seed: the cycle plan's choice of output swings, or of hands of a destroyed target brought in).
 *
 * The unknowns are the counts a cycle of every edge and the items of its main product each machine makes a cycle. The
 * rows are one per edge and one per machine:
 * - an edge that loads a machine moves its share of what the machine's crafts take of its item: the item a craft takes
 *   over what a craft makes, times what the machine makes. For inserters it is split evenly among those that bring the
 *   machine the item, over the edge's hand. For drills it is split evenly among those that mine the item into the machine,
 *   over the DRILL_PLAN_UNIT items of one count. A machine that places a result into the machine supplies all of that
 *   item, with no hand; a modelled fuel that comes with the ingredients is one more item a craft takes;
 * - an edge that fills a container moves its share of what every edge taking from the container moves, split evenly among
 *   the inserters that drop into the container, each at its own hand. What the takers of a destroyed target's results bring
 *   there is set, and the others share the rest. Where machines place results into the container (and
 *   no drill does), each item is split evenly among the machines and the inserters that supply it, and a machine that
 *   places several results that are taken makes what the one that needs the most crafts asks;
 * - an edge that fills a lane moves its share of what every edge taking off the belt moves of its item, split evenly among
 *   the inserters that drop the item onto the belt, at its own hand; consumers outside the build that empty an export
 *   belt draw from its fillers too, but for the target itself never from the inserters it leaves the build through: the
 *   seed alone says what those move;
 * - a machine makes what the target asks of it directly plus what the edges taking from it move, and what the machines
 *   that place results into others are asked;
 * - inserters can pass an item around a ring of containers and belts. What comes back around the ring is nothing new, so an
 *   inserter that only brings items back has no share, and the others fill the place for all that leaves the ring.
 * Hands need not be whole a cycle: the window cycle is the lcm of their denominators (the repetitions vector), and a machine's
 * crafts need not be whole at all (it carries part crafts and productivity from one cycle to the next).
 *
 * The system is solved in exact fractions by substitution, the consumers first: the machine rows, condensed into their
 * strongly connected parts (the loops of machines that feed each other), are solved one part at a time, a loop as its
 * own sub-system by Gaussian elimination, and every edge row then follows from the machines it serves. A loop whose
 * sub-system is singular uses up everything it makes: no amount of crafting meets the target, which is refused (the
 * named check `LOOP_USES_ALL`). Fuel is rounded up to the fractions of a hand the ingredients come in (fuelRoundedUp),
 * so the system is solved with the fuel and without it.
 *
 * The demand walk this replaced eliminated every machine row at once. In exact fractions both give the same solution, and
 * on every sample and blast job they give the same fractions. They part, deliberately, where the walk's elimination grew
 * past what a fraction holds and was rounded: the circuit export build with its machines listed in the other order, at 97/13 output swings,
 * gave 184996821348687/9740259739640 hands of iron plate a cycle, where the rows solved loop by loop give 2716/143. Where
 * the exact figure itself does not fit a fraction (a denominator past 2^53, as an export's hands from a cycle of decimal
 * ticks can make), both are rounded, within a double's step of it.
 *
 * Synchronous dataflow models a producer's `held_limit` and a consumer's insertion limit as bounded buffers: back edges
 * with that many initial tokens. A back edge's row is its forward edge's with the sign turned, so it changes no solution
 * of `Γq = 0` and is no row here; the limits bound which window cycles can run (P-limit, P-stock), not the hands of one.
 *
 * The transfers are listed from the target's edges back to the inputs: the target's edges, the fillers of the export
 * belts, then each machine's loaders from the output back, every filler after the edge it fills for.
 */
import assert from "../../common/assert";
import type { Config } from "../../config/schema";
import Fraction, { fraction, lcm } from "../../data-types/fraction";
import type { MachineNode, PlannerFacts } from "../../data-types/planner-facts";
import type { GraphEdge, PlannerGraph } from "../../data-types/planner-graph";
import { toPlannerFacts } from "../facts/to-planner-facts";
import { cappedFillerShares } from "./balance-capacity";
import { fillerViewOf, ringClosersOf, sourceOf, stepOf } from "./balance-rings";
import { assertSomethingToBring, isListedOutput, sharesRest, type SeededView } from "./balance-shares";
import { loopUsesAll, solveMade } from "./balance-solve";
import { exportDemandOf } from "./export-demand";
import { isConstantSupplyOf, nodeKeyOf } from "./feasibility/demand";
import { fractionOf } from "../../entities/traits/ratio";
import { plannerGraphOf } from "../graph/build-graph";

/**
 * The unit of 16 items in which the plan counts what a mining drill drops. A drill drops what it mines straight into its
 * sink, with no inserter, no hand and no swing, so the number is not any inserter's hand: it (count = items / 16) sets how
 * many whole units a base cycle holds and so the cycle's length together with the inserters' hands. It was the hand of the
 * legendary stack inserter that the samples are built with, and it is kept at 16 for every build so that a drill's plan
 * does not move when an inserter's prototype does. Nothing in the game data says what a drill's unit should be; whether it
 * should follow the hand of the inserters beside it is open.
 */
export const DRILL_PLAN_UNIT = 16;

/** The planner facts and graph of a build, which the balance is solved over */
export interface BalanceBuild {
    readonly facts: PlannerFacts;
    readonly graph: PlannerGraph;
}

const built = new WeakMap<Config, BalanceBuild>();

/** The facts and graph of a config, made once per config object */
export function balanceBuildOf(config: Config): BalanceBuild {
    let build = built.get(config);
    if (build === undefined) {
        const facts = toPlannerFacts(config);
        build = { facts, graph: plannerGraphOf(facts) };
        built.set(config, build);
    }
    return build;
}

/** Fuel burned per craft is counted in parts of an item this small, rounded up, to keep its fraction simple */
const FUEL_PARTS_PER_ITEM = 1000;

/** An inserter of the target and the hand it moves of the target item */
export interface SeedInserter {
    readonly entity: string;
    readonly hand: number;
}

interface SeedBase {
    /** Ticks of the cycle, exact, for what consumers outside the build take off export belts; absent: none is drawn */
    readonly cycle_ticks?: Fraction;
}

/** What the target's edges move a cycle, for a target that counts an item made */
interface MadeSeed extends SeedBase {
    readonly counts: "made";
    readonly item: ItemRef;
    /**
     * Each machine that makes the target, with the inserters that take it out of the build (`takers`), and where it puts
     * the target into containers that they take it from, the inserters that put it there (`feeders`, else empty).
     * An inserter with no filter that takes the target out counts too, though it carries nothing: its hand is its own.
     * Each taker has its `part` of the machine's output swings (`outputPartsOf`).
     */
    readonly outputs: readonly { readonly machine: string; readonly takers: readonly (SeedInserter & { readonly part: Fraction })[]; readonly feeders: readonly SeedInserter[] }[];
    /** Output swings a cycle of each machine, split among its takers by their parts */
    readonly swings: Fraction;
    /** Per-machine shares where machines of the same recipe run at different speeds */
    readonly output_shares?: ReadonlyMap<string, Fraction>;
    /** The hand the output swings are counted in */
    readonly hand: number;
}

interface FluidSeed extends SeedBase {
    readonly counts: "fluid";
    readonly outputs: readonly { readonly machine: string; readonly amount: Fraction }[];
    readonly cycle_ticks: Fraction;
}

/** What the target's edges move a cycle, for a target that counts an item destroyed */
export interface DestroyedSeed extends SeedBase {
    readonly counts: "destroyed";
    readonly item: ItemRef;
    /** Hands of the item brought into each machine a cycle */
    readonly hands: Fraction;
    /**
     * Each machine that destroys it: the inserters that bring it in from outside, the crafts that makes, and the
     * inserters that take each of its results out of the container it places them into
     */
    readonly machines: readonly {
        readonly machine: string;
        readonly bringing: readonly string[];
        readonly crafts: Fraction;
        readonly results: readonly { readonly item: ItemRef; readonly takers: readonly string[] }[];
    }[];
}

export type BalanceSeed = MadeSeed | FluidSeed | DestroyedSeed;

/** One item an inserter or a drill moves a cycle, in counts: an inserter's hands, a drill's units of DRILL_PLAN_UNIT items */
export interface BalancedItem {
    readonly item: ItemRef;
    readonly count: Fraction;
}

/** What an inserter or a drill moves a cycle */
export interface BalancedTransfer {
    /** The inserter or drill, "inserter:5", "drill:1" */
    readonly entity: string;
    /** In the order it carries them */
    readonly items: readonly BalancedItem[];
    readonly total: Fraction;
    /**
     * The count a cycle that the machine needs, ingredients and fuel together, before the fuel is rounded up; set on every
     * inserter or drill that loads a machine of a made target
     */
    readonly needed?: Fraction;
    /** The items of one count: an inserter's hand of the first item it carries; DRILL_PLAN_UNIT for a drill */
    readonly items_per_count: number;
}

export interface Balance {
    readonly transfers: readonly BalancedTransfer[];
    /** Items of its main product each machine makes a cycle, by machine; for a destroyed target, its crafts' worth */
    readonly made: ReadonlyMap<string, Fraction>;
}

// ---------------------------------------------------------------------------------------------------------------------
// The graph as the rows read it
// ---------------------------------------------------------------------------------------------------------------------

interface BalanceView extends SeededView {
    readonly machines: readonly MachineNode[];
    /** The machines of the target, whose own work the cycle sets */
    readonly targets: ReadonlySet<string>;
}

function viewOf(facts: PlannerFacts, graph: PlannerGraph, seed: BalanceSeed): BalanceView {
    return { ...fillerViewOf(facts, graph), destroyed: seed.counts === "destroyed", machines: facts.nodes.filter((it): it is MachineNode => it.kind === "machine"),
        targets: new Set((seed.counts === "destroyed" ? seed.machines : seed.outputs).map(it => it.machine)) };
}

/** The distinct entities of edges, in edge order */
const entitiesOf = (edges: readonly GraphEdge[]): string[] => [...new Set(edges.map(edge => edge.entity))];

/** What a craft of a machine makes of an item, exact; of its main product where no item is named */
function perCraftOf(node: MachineNode, item?: ItemRef): Fraction {
    const result = item === undefined ? node.yield.results.find(it => it.main) : node.yield.results.find(it => sameItem(it.item, item));
    assert(result !== undefined, `${node.key} makes no ${item === undefined ? "main product" : itemLabel(item)}`);
    return fractionOf(result.per_craft);
}

/** The hand of an inserter of an item, as its edge of the item has it */
function handOf(view: BalanceView, entity: string, item: ItemRef): number {
    const edge = view.edges_of.get(entity)?.find(it => sameItem(it.item, item));
    assert(edge !== undefined && edge.hand !== null, `${entity} carries no ${itemLabel(item)}`);
    return edge.hand;
}

const carries = (view: BalanceView, entity: string, item: ItemRef): boolean =>
    (view.edges_of.get(entity) ?? []).some(edge => sameItem(edge.item, item));

// ---------------------------------------------------------------------------------------------------------------------
// The transfers as they are listed
// ---------------------------------------------------------------------------------------------------------------------

/** Transfers by entity in the order first listed; what is listed again of an entity is added to it */
class Listing {
    readonly by_entity = new Map<string, BalancedTransfer>();

    add(transfer: BalancedTransfer): void {
        const existing = this.by_entity.get(transfer.entity);
        if (existing === undefined) {
            this.by_entity.set(transfer.entity, transfer);
            return;
        }
        const items = existing.items.map(it => ({ ...it }));
        for (const added of transfer.items) {
            const at = items.findIndex(it => sameItem(it.item, added.item));
            if (at === -1) items.push({ ...added });
            else items[at] = { item: added.item, count: items[at].count.add(added.count) };
        }
        this.by_entity.set(transfer.entity, {
            entity: existing.entity,
            items,
            total: existing.total.add(transfer.total),
            ...(existing.needed === undefined && transfer.needed === undefined ? {}
                : { needed: (existing.needed ?? existing.total).add(transfer.needed ?? transfer.total) }),
            items_per_count: existing.items_per_count,
        });
    }

    values(): BalancedTransfer[] {
        return [...this.by_entity.values()];
    }
}

/** Items of its main product by machine, in the order first asked */
type MachineItems = Map<string, Fraction>;

/** Items a cycle asked of machines */
class Asked {
    /** What is taken straight from a machine, all of it added up */
    readonly machines: MachineItems = new Map();
    /**
     * What is taken of each result a machine places into a container, and of each by-product that `taker` gets from machines alone, in
     * items of its main product: a craft makes every result, so the machine makes what the result that needs the most crafts asks (`solveLed`)
     */
    readonly placed: { readonly machine: string; readonly item: ItemRef; readonly items: Fraction }[] = [];
    /** Set while the source of a fuel-only inserter is asked: an infinity chest that gives the fuel then asks nothing */
    for_fuel = false;
    /** Set while the export belts are filled: the cycle in which a machine makes no more than it can (`cappedFillerShares`) */
    export_cycle?: Fraction;

    /** `taker`: the machine that all of it is for; none for what leaves the build */
    constructor(readonly taker?: string) {}

    /** The sums, of the placed results only those `leads` names */
    led(leads: ReadonlyMap<string, ItemRef>): MachineItems {
        const sums = new Map(this.machines);
        for (const { machine, item, items } of this.placed) if (sameItem(leads.get(machine), item)) ask(sums, machine, items);
        return sums;
    }

    /** Every machine asked of anything */
    get asked_machines(): string[] {
        return [...this.machines.keys(), ...this.placed.map(it => it.machine)];
    }
}

function ask(asked: MachineItems, machine: string, items: Fraction): void {
    asked.set(machine, (asked.get(machine) ?? fraction(0)).add(items));
}

// ---------------------------------------------------------------------------------------------------------------------
// The edge rows
// ---------------------------------------------------------------------------------------------------------------------

type PlannedFuel = NonNullable<MachineNode["energy"]["fuel"]>;
/** The inserters that bring a machine its fuel alone, which is no ingredient: the fuel has a clock of its own then */
function fuelOnlyInsertersOf(view: BalanceView, node: MachineNode, fuel: PlannedFuel): string[] {
    if (node.production.inputs.some(input => sameItem(input.item, fuel.item))) return [];
    return entitiesOf((view.into.get(node.key) ?? []).filter(edge => edge.via === "inserter"))
        .filter(entity => view.edges_of.get(entity)!.every(edge => sameItem(edge.item, fuel.item)));
}

/** What a craft burns, rounded up to parts of an item, over what it makes */
const fuelRatioOf = (node: MachineNode, fuel: PlannedFuel): Fraction =>
    fraction(Math.ceil(fuel.per_craft * FUEL_PARTS_PER_ITEM), FUEL_PARTS_PER_ITEM).divide(perCraftOf(node));

/** What the fuel-only inserters of a machine take, an even share each, asked of their sources. Their own clocks are not in the plan */
function fuelSuppliersOf(view: BalanceView, node: MachineNode, output_items: Fraction, listing: Listing, asked: Asked): void {
    const fuel = node.energy.fuel;
    if (fuel === null) return;
    const inserters = fuelOnlyInsertersOf(view, node, fuel);
    asked.for_fuel = true;
    for (const entity of inserters) {
        const hands = fuelRatioOf(node, fuel).multiply(output_items).divide(inserters.length).divide(handOf(view, entity, fuel.item));
        fillersOf(view, entity, hands, [{ item: fuel.item, count: hands }], listing, asked, []);
    }
    asked.for_fuel = false;
}

/**
 * The rows of the edges that load a machine making `output_items` a cycle, and of the edges that fill what they take
 * from: each is listed with what it moves, and what they take from other machines is asked of those (`asked`)
 */
function loadersOf(
    view: BalanceView, node: MachineNode, output_items: Fraction, listing: Listing, asked: Asked,
    include_fuel: boolean, except_items: ItemSet = new ItemSet(),
): void {
    const made_per_craft = perCraftOf(node);
    // what a craft takes of each item over what it makes: 3 of A for 6 made is 1/2
    const ratios = new ItemMap<Fraction>();
    for (const input of node.production.inputs) {
        if (!except_items.has(input.item)) {
            ratios.set(input.item, fraction(input.per_craft).divide(made_per_craft));
        }
    }
    const fuel = node.energy.fuel;
    if (include_fuel && fuel !== null && fuelOnlyInsertersOf(view, node, fuel).length === 0) {
        ratios.set(fuel.item, (ratios.get(fuel.item) ?? fraction(0)).add(fuelRatioOf(node, fuel)));
    }

    const into = view.into.get(node.key) ?? [];
    // a result placed directly is supplied all by the first machine that places it, with no hand
    for (const edge of into.filter(it => it.via === "placement" && view.node.get(it.entity)?.kind === "machine")) {
        const ratio = ratios.get(edge.item);
        if (ratio === undefined) continue;
        const placer = view.node.get(edge.entity) as MachineNode;
        ask(asked.machines, placer.key, output_items.multiply(ratio).multiply(perCraftOf(placer)).divide(perCraftOf(placer, edge.item)));
        ratios.delete(edge.item);
    }

    const inserter_edges = into.filter(it => it.via === "inserter");
    const inserters_per_item = new ItemMap<number>();
    for (const edge of inserter_edges) {
        inserters_per_item.set(edge.item, (inserters_per_item.get(edge.item) ?? 0) + 1);
    }
    for (const entity of entitiesOf(inserter_edges)) {
        const items: BalancedItem[] = [];
        let total = fraction(0);
        for (const edge of view.edges_of.get(entity)!) {
            const ratio = ratios.get(edge.item);
            if (ratio === undefined) continue;
            const hands = ratio.multiply(output_items).divide(inserters_per_item.get(edge.item) ?? 1).divide(edge.hand!);
            items.push({ item: edge.item, count: hands });
            total = total.add(hands);
        }
        if (items.length > 0) {
            listing.add({ entity, items, total, items_per_count: handOf(view, entity, items[0].item) });
            fillersOf(view, entity, total, items, listing, asked, []);
        }
    }

    const drill_edges = into.filter(it => it.via === "placement" && view.node.get(it.entity)?.kind === "drill");
    for (const edge of drill_edges) {
        const ratio = ratios.get(edge.item);
        if (ratio === undefined) continue;
        const drills = drill_edges.filter(it => sameItem(it.item, edge.item)).length;
        const count = ratio.multiply(output_items).divide(drills).divide(DRILL_PLAN_UNIT);
        listing.add({ entity: edge.entity, items: [{ item: edge.item, count }], total: count, items_per_count: DRILL_PLAN_UNIT });
    }
}

/**
 * Whether a machine gets an item from machines of the build alone, straight or through finite containers. A belt can have it
 * from outside too
 */
function comesFromMachinesAlone(view: BalanceView, taker: string, item: ItemRef): boolean {
    const places = new Set([taker]);
    for (const place of places) {
        const edges = (view.into.get(place) ?? []).filter(edge => sameItem(edge.item, item));
        if (edges.length === 0) return false;
        for (const edge of edges) {
            const from = view.node.get(edge.via === "placement" ? edge.entity : nodeKeyOf(edge.from));
            if (from?.kind === "machine") continue;
            if (from?.kind !== "container" || from.storage.constant_supply) return false;
            places.add(from.key);
        }
    }
    return true;
}

/**
 * The rows of what an inserter takes from: a machine is asked for its items, in the hands of the first, but for a by-product that
 * the machine it is for gets from machines alone: that asks for the crafts that make it. A container's and a belt's fillers are
 * listed. `path`: the containers and belts passed on the way from the machine
 */
function fillersOf(
    view: BalanceView, entity: string, total: Fraction, items: readonly BalancedItem[], listing: Listing, asked: Asked, path: readonly string[],
): void {
    const source = sourceOf(view, entity);
    const hand = (item: ItemRef) => handOf(view, entity, item);
    if (source?.kind === "machine") {
        const maker = view.node.get(source.place) as MachineNode;
        const needed = items.filter(({ item }) => maker.yield.results.some(it => !it.main && sameItem(it.item, item))
            && asked.taker !== undefined && comesFromMachinesAlone(view, asked.taker, item));
        for (const { item, count: hands } of needed) {
            asked.placed.push({ machine: maker.key, item, items: hands.multiply(hand(item)).multiply(perCraftOf(maker)).divide(perCraftOf(maker, item)) });
        }
        const first = items.find(it => !needed.includes(it));
        if (first !== undefined) ask(asked.machines, maker.key, needed.reduce((rest, it) => rest.subtract(it.count), total).multiply(hand(first.item)));
    } else if (source?.kind === "container") {
        if (asked.for_fuel && isConstantSupplyOf(view.node.get(source.place), items[0].item)) return;
        containerFillersOf(view, source.place, hand, items, listing, asked, path);
    } else if (source?.kind === "lane") {
        beltFillersOf(view, source.place, hand, items, listing, asked, [...path, stepOf(view, entity)!], undefined, view.splitter_feeders.get(entity));
    }
}

/**
 * The machines that place their results into a container, one entry a result. None where a drill drops into it too: such a
 * container shares an item among its inserters only.
 */
function placersOf(view: BalanceView, container: string): { machine: MachineNode; item: ItemRef }[] {
    const placements = (view.into.get(container) ?? []).filter(edge => edge.via === "placement")
        .map(edge => ({ machine: view.node.get(edge.entity), item: edge.item }));
    return placements.some(it => it.machine?.kind === "drill") ? []
        : placements.filter((it): it is { machine: MachineNode; item: ItemRef } => it.machine?.kind === "machine");
}

/**
 * What is taken of each item in all. Two lanes of a belt that ask for one item are two entries of what is taken, and a machine
 * has its output only once to give to both. Where it cannot make an even share, its one share is for all the entries.
 */
function summedByItem(taken: readonly BalancedItem[]): BalancedItem[] {
    const sums = new ItemMap<Fraction>();
    for (const { item, count } of taken) sums.set(item, sums.get(item)?.add(count) ?? count);
    return [...sums].map(([item, count]) => ({ item, count }));
}

/**
 * A container passes on what is taken from it, item by item: an even share among the inserters that bring the item into it,
 * each in its own hands, and the machines that place it there; the machines of the target are asked for nothing more.
 * Listed inserters are not counted where the others share the rest: `askLessOf` takes off once what those bring.
 */
function containerFillersOf(
    view: BalanceView, container: string, downstreamHand: (item: ItemRef) => number,
    taken: readonly BalancedItem[], listing: Listing, asked: Asked, from_path: readonly string[],
): void {
    const path = [...from_path, container];
    const fillers = entitiesOf((view.into.get(container) ?? []).filter(edge => edge.via === "inserter"));
    const placers = placersOf(view, container);
    const closers = new ItemMap(taken.map(({ item }) => [item, ringClosersOf(view, fillers.filter(it => carries(view, it, item)), item, path)]));
    const sharing = (item: ItemRef) => placers.filter(it => sameItem(it.item, item)).length
        + fillers.filter(filler => carries(view, filler, item) && !closers.get(item)!.includes(filler)
            && !(isListedOutput(view, filler, item) && sharesRest(view, container, item))).length;
    const capped = new ItemMap(summedByItem(taken).map(({ item, count }) => [item, asked.export_cycle === undefined || placers.length > 0 ? null
        : cappedFillerShares(view, fillers.filter(it => carries(view, it, item) && !closers.get(item)!.includes(it)), item,
            count.multiply(downstreamHand(item)), { cycle_ticks: asked.export_cycle, asked: asked.machines }, it => handOf(view, it, item), container)]));
    for (const { machine, item } of placers.filter(it => !view.targets.has(it.machine.key))) {
        const take = taken.find(it => sameItem(it.item, item));
        if (take === undefined) continue;
        asked.placed.push({ machine: machine.key, item, items: take.count.multiply(downstreamHand(item)).divide(sharing(item))
            .multiply(perCraftOf(machine)).divide(perCraftOf(machine, item)) });
    }
    for (const filler of fillers) {
        const items: BalancedItem[] = [];
        let total = fraction(0);
        for (const take of taken) {
            if (!carries(view, filler, take.item) || closers.get(take.item)!.includes(filler) || isListedOutput(view, filler, take.item)) continue;
            const of_all = capped.get(take.item)?.get(filler);
            if (of_all !== undefined && items.some(it => sameItem(it.item, take.item))) continue;
            const hands = of_all
                ?? take.count.divide(sharing(take.item)).multiply(downstreamHand(take.item)).divide(handOf(view, filler, take.item));
            items.push({ item: take.item, count: hands });
            total = total.add(hands);
        }
        if (items.length > 0) {
            listing.add({ entity: filler, items, total, items_per_count: handOf(view, filler, items[0].item) });
            fillersOf(view, filler, total, items, listing, asked, path);
        }
    }
}

/**
 * A belt passes on what is taken off it, item by item: each inserter that drops an item onto it moves its share of what
 * is taken of the item, an even share among those that drop the item, in its own hands. On an export belt, a machine that
 * cannot make an even share makes what it can, and the others share the rest. A belt nothing fills brings its
 * items from outside the build. `path` ends with the belt's step.
 */
function beltFillersOf(
    view: BalanceView, belt: string, downstreamHand: (item: ItemRef) => number, taken: readonly BalancedItem[],
    listing: Listing, asked: Asked, path: readonly string[],
    include: (filler: string) => boolean = () => true, through_splitters?: ItemMap<readonly string[]>,
): void {
    for (const edge of view.into.get(belt) ?? []) {
        if (edge.via !== "placement" || view.node.get(edge.entity)?.kind !== "drill") continue;
        const take = taken.find(it => sameItem(it.item, edge.item));
        if (!take) continue;
        const count = take.count.multiply(downstreamHand(edge.item)).divide(DRILL_PLAN_UNIT);
        listing.add({ entity: edge.entity, items: [{ item: edge.item, count }], total: count, items_per_count: DRILL_PLAN_UNIT });
    }
    const direct = entitiesOf((view.into.get(belt) ?? []).filter(edge => edge.via === "inserter")).filter(include);
    const fillers = through_splitters === undefined ? direct : [...new Set([...direct, ...[...through_splitters.values()].flat()])];
    const reaches = (filler: string, item: ItemRef) => carries(view, filler, item)
        && (through_splitters === undefined || direct.includes(filler) || through_splitters.get(item)?.includes(filler) === true);
    const closers = new ItemMap(taken.map(({ item }) => [item, ringClosersOf(view, fillers.filter(it => reaches(it, item)), item, path)]));
    const feeds = (filler: string, item: ItemRef) => reaches(filler, item) && !closers.get(item)!.includes(filler);
    // a belt on the way to the export belt can have other takers, which ask for their own part: the shares stay even there
    const capped = new ItemMap(summedByItem(taken).map(({ item, count }) => [item, asked.export_cycle === undefined || path.length > 1 ? null
        : cappedFillerShares(view, fillers.filter(it => feeds(it, item)), item, count.multiply(downstreamHand(item)), { cycle_ticks: asked.export_cycle, asked: asked.machines }, it => handOf(view, it, item))]));
    for (const filler of fillers) {
        const items: BalancedItem[] = [];
        let total = fraction(0);
        for (const take of taken) {
            if (!feeds(filler, take.item) || isListedOutput(view, filler, take.item)) continue;
            const sharing = fillers.filter(it => feeds(it, take.item)).length;
            const of_all = capped.get(take.item)?.get(filler);
            if (of_all !== undefined && items.some(it => sameItem(it.item, take.item))) continue;
            const hands = of_all
                ?? take.count.divide(sharing).multiply(downstreamHand(take.item)).divide(handOf(view, filler, take.item));
            items.push({ item: take.item, count: hands });
            total = total.add(hands);
        }
        if (items.length > 0) {
            listing.add({ entity: filler, items, total, items_per_count: handOf(view, filler, items[0].item) });
            fillersOf(view, filler, total, items, listing, asked, path);
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The machine rows
// ---------------------------------------------------------------------------------------------------------------------

/**
 * `solveMade`, where a machine asked for several results makes what the one that needs the most crafts asks. Each round
 * lets the result that asks the most lead, until none asks more than the one that leads.
 */
function solveLed(machines: readonly string[], direct: Asked, asks: ReadonlyMap<string, Asked>): MachineItems {
    const leads = new Map<string, ItemRef>();
    const placed = [direct, ...asks.values()].flatMap(it => it.placed);
    for (const { machine, item } of placed) if (!leads.has(machine)) leads.set(machine, item);
    for (let rounds = placed.length; ; rounds--) {
        const made = solveMade(machines, direct.led(leads), new Map([...asks].map(([machine, asked]) => [machine, asked.led(leads)])));
        const needs = new Map<string, ItemMap<Fraction>>();
        for (const [consumer, asked] of [[null, direct] as const, ...asks]) {
            for (const { machine, item, items } of asked.placed) {
                const of_machine = needs.get(machine) ?? new ItemMap<Fraction>();
                of_machine.set(item, (of_machine.get(item) ?? fraction(0)).add(items.multiply(consumer === null ? 1 : made.get(consumer)!)));
                needs.set(machine, of_machine);
            }
        }
        let changed = false;
        for (const [machine, of_machine] of needs) {
            for (const [item, need] of of_machine) {
                if (!(need.subtract(of_machine.get(leads.get(machine)!)!).get_numerator > 0)) continue;
                leads.set(machine, item);
                changed = true;
            }
        }
        if (!changed) return made;
        // only a loop that gives back all it takes can go on raising what is asked
        assert(rounds > 0, loopUsesAll([...leads.keys()][0]));
    }
}

/**
 * The loaders of every machine for what the machines make: the machine rows solved, then the edge rows, each machine's
 * loaders listed from the machines asked directly back to the inputs
 */
function machineLoaders(view: BalanceView, direct: Asked, include_fuel: boolean): { listing: Listing; made: Map<string, Fraction> } {
    const machines = view.machines.map(it => it.key);
    // what one item made by each machine asks of the machines it takes from
    const asks = new Map<string, Asked>();
    for (const node of view.machines) {
        const asked = new Asked(node.key);
        loadersOf(view, node, fraction(1), new Listing(), asked, include_fuel);
        asks.set(node.key, asked);
    }
    const fueled = include_fuel ? fueledFromOutside(view, asks) : [];
    // what is taken straight from a machine that is asked for a by-product too is one more result that may need the most crafts
    const all = [direct, ...asks.values()];
    for (const { machine } of all.flatMap(it => it.placed)) for (const { machines: straight, placed } of all) {
        if (view.edges_of.has(machine) || !straight.has(machine)) continue;
        placed.push({ machine, item: (view.node.get(machine) as MachineNode).yield.results.find(it => it.main)!.item, items: straight.get(machine)! });
        straight.delete(machine);
    }
    const made = solveLed(machines, direct, asks);

    const listing = new Listing();
    const listed = new Set<string>();
    const list = (machine: string): void => {
        if (listed.has(machine)) return;
        listed.add(machine);
        const items = made.get(machine) ?? fraction(0);
        if (items.toDecimal() <= 0) return;
        const node = view.node.get(machine) as MachineNode;
        loadersOf(view, node, items, listing, new Asked(), include_fuel);
        if (fueled.includes(node)) fuelSuppliersOf(view, node, items, listing, new Asked());
        asks.get(machine)!.asked_machines.forEach(list);
    };
    direct.asked_machines.forEach(list);
    return { listing, made };
}

/** Adds what fuel-only inserters ask to the machines outside a loop, and returns those. In a loop, a machine burns part of what is planned. */
function fueledFromOutside(view: BalanceView, asks: ReadonlyMap<string, Asked>): MachineNode[] {
    const fuel_asks = new Map(view.machines.map(node => {
        const asked = new Asked();
        fuelSuppliersOf(view, node, fraction(1), new Listing(), asked);
        return [node.key, asked];
    }));
    const fueled = view.machines.filter(node => {
        const reached = new Set(fuel_asks.get(node.key)!.asked_machines);
        // a set goes on to what is added while it is read
        for (const machine of reached) for (const next of [asks, fuel_asks]) next.get(machine)!.asked_machines.forEach(it => reached.add(it));
        return !reached.has(node.key);
    });
    for (const node of fueled) fuelSuppliersOf(view, node, fraction(1), new Listing(), asks.get(node.key)!);
    return fueled;
}

/**
 * Fuel is burned at a rate that has nothing to do with the hands of the plan, so counted exactly it would stretch the
 * window cycle to fit it. What an inserter carries on top of its ingredients is rounded up to the fractions of a hand its
 * ingredients already come in: a little more room than the fuel needs, in a window cycle that stays the same.
 */
function fuelRoundedUp(with_fuel: BalancedTransfer, without_fuel: BalancedTransfer | undefined): BalancedTransfer {
    const cycles = without_fuel?.total.get_denominator ?? 1;
    const items = with_fuel.items.map(transfer => {
        const exact = without_fuel?.items.find(it => sameItem(it.item, transfer.item))?.count ?? fraction(0);
        const for_fuel = transfer.count.toDecimal() - exact.toDecimal();
        if (for_fuel <= 1e-9) {
            return { item: transfer.item, count: exact };
        }
        const parts = Math.max(cycles, exact.get_denominator);
        return { item: transfer.item, count: exact.add(fraction(Math.ceil(for_fuel * parts - 1e-9), parts)) };
    }).filter(it => it.count.toDecimal() > 0);
    return {
        entity: with_fuel.entity,
        items,
        total: items.reduce((sum, it) => sum.add(it.count), fraction(0)),
        needed: with_fuel.total,
        items_per_count: with_fuel.items_per_count,
    };
}

// ---------------------------------------------------------------------------------------------------------------------
// The two targets
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The rows of the export belts, from the fillers other than the target's own. An inserter that brings a made target out of
 * a container still counts among those that share the item, and moves no more. For a destroyed target, the others share what
 * the listed takers that drop onto the belt leave
 */
function exportFillersOf(view: BalanceView, cycle_ticks: Fraction | undefined, listing: Listing, direct: Asked): void {
    if (cycle_ticks === undefined) return;
    const belts = [...new Set([...view.node.values()].flatMap(node => node.kind === "lane" ? [node.entity] : []))];
    direct.export_cycle = cycle_ticks;
    for (const belt of belts) {
        const set = !view.destroyed ? [] : entitiesOf(view.into.get(belt) ?? []).filter(it => isListedOutput(view, it)).flatMap(it =>
            listing.by_entity.get(it)!.items.map(({ item, count }) => ({ item, items: count.multiply(handOf(view, it, item)) })));
        beltFillersOf(view, belt, () => 1, exportDemandOf(view.node, belt, cycle_ticks, set), listing, direct, [belt],
            filler => !view.targets.has(nodeKeyOf(view.edges_of.get(filler)![0].from)) && !(view.destroyed && isListedOutput(view, filler)));
    }
    direct.export_cycle = undefined;
}

/** Lists the loaders of every machine that something is asked of, and gives what the machines make */
function askedLoadersOf(view: BalanceView, listing: Listing, direct: Asked): Map<string, Fraction> {
    const without_fuel = machineLoaders(view, direct, false);
    const with_fuel = machineLoaders(view, direct, true);
    for (const planned of with_fuel.listing.values()) {
        listing.add(fuelRoundedUp(planned, without_fuel.listing.by_entity.get(planned.entity)));
    }
    return with_fuel.made;
}

function balanceMade(view: BalanceView, seed: MadeSeed | FluidSeed): Balance {
    const listing = new Listing();
    const direct = new Asked();
    if (seed.counts === "fluid") {
        for (const output of seed.outputs) ask(direct.machines, output.machine, output.amount);
    } else for (const output of seed.outputs) {
        const swings = seed.output_shares?.get(output.machine) ?? seed.swings;
        for (const taker of output.takers) {
            const hands = swings.multiply(taker.part);
            listing.add({ entity: taker.entity, items: [{ item: seed.item, count: hands }], total: hands, items_per_count: taker.hand });
        }
        // through containers: the feeders put into them what the takers take out, at their own hands
        if (output.feeders.length > 0) {
            const items_per_feeder = swings.multiply(seed.hand).divide(output.feeders.length);
            for (const feeder of output.feeders) {
                const hands = items_per_feeder.divide(feeder.hand);
                listing.add({ entity: feeder.entity, items: [{ item: seed.item, count: hands }], total: hands, items_per_count: feeder.hand });
            }
        }
        ask(direct.machines, output.machine, swings.multiply(seed.hand));
    }

    const takers = seed.counts === "fluid" ? [] : seed.outputs.flatMap(output => [...output.takers, ...output.feeders].map(it => it.entity));
    exportFillersOf(seed.counts === "fluid" ? view : { ...view, listed_output: [{ item: seed.item, takers }] }, seed.cycle_ticks, listing, direct);
    const made = askedLoadersOf(view, listing, direct);
    if (seed.counts === "fluid") {
        for (const output of seed.outputs) {
            const machine = view.node.get(output.machine) as MachineNode;
            for (const item of machine.yield.results.filter(result => result.product_kind !== "fluid")) {
                let remaining = perCraftOf(machine, item.item);
                const outlets: string[] = [];
                for (const [entity, edges] of view.edges_of) {
                    if (!edges.some(edge => edge.via === "inserter" && nodeKeyOf(edge.from) === machine.key && sameItem(edge.item, item.item))) continue;
                    const planned = listing.by_entity.get(entity);
                    if (planned === undefined) outlets.push(entity);
                    else {
                        const transfer = planned.items.find(transfer => sameItem(transfer.item, item.item));
                        if (transfer !== undefined) remaining = remaining.subtract(transfer.count.multiply(handOf(view, entity, item.item)));
                    }
                }
                if (!(remaining.get_numerator > 0) || outlets.length === 0) continue;
                const amount = remaining.divide(outlets.length);
                for (const outlet of outlets) {
                    const hand = handOf(view, outlet, item.item);
                    const hands = amount.divide(hand);
                    listing.add({ entity: outlet, items: [{ item: item.item, count: hands }], total: hands, items_per_count: hand });
                }
            }
        }
    }
    return { transfers: listing.values(), made };
}

function balanceDestroyed(view: BalanceView, seed: DestroyedSeed): Balance {
    const listing = new Listing();
    const made = new Map<string, Fraction>();
    for (const destroying of seed.machines) {
        const node = view.node.get(destroying.machine) as MachineNode;
        for (const entity of destroying.bringing) {
            const hands = seed.hands.divide(destroying.bringing.length);
            listing.add({ entity, items: [{ item: seed.item, count: hands }], total: hands, items_per_count: handOf(view, entity, seed.item) });
        }
        for (const result of destroying.results) {
            const per_taker = perCraftOf(node, result.item).multiply(destroying.crafts).divide(result.takers.length);
            for (const taker of result.takers) {
                const hands = per_taker.divide(handOf(view, taker, result.item));
                listing.add({ entity: taker, items: [{ item: result.item, count: hands }], total: hands, items_per_count: handOf(view, taker, result.item) });
            }
        }
        // its other ingredients and fuel, as any machine's making what these crafts make
        const items = destroying.crafts.multiply(perCraftOf(node));
        made.set(node.key, items);
        const others = new Listing();
        loadersOf(view, node, items, others, new Asked(), true, new ItemSet([seed.item]));
        others.values().forEach(planned => listing.add(planned));
    }
    // beside the destroyed item, export belts as for a made one. The machines that destroy it are asked for nothing more
    const direct = new Asked();
    const export_view = { ...view, listed_output: seed.machines.flatMap(it => it.results) };
    // first, as an item that two lanes ask for is then added to one amount
    askLessOf(export_view, listing, direct);
    exportFillersOf(export_view, seed.cycle_ticks, listing, direct);
    if (direct.asked_machines.length > 0) {
        askedLoadersOf(export_view, listing, direct).forEach((items, machine) => { if (!view.targets.has(machine)) made.set(machine, items); });
    }
    assertSomethingToBring(export_view, listing.values());
    return { transfers: listing.values(), made };
}

/**
 * Asks once, as a negative amount, what the listed inserters bring into containers of the others that supply it there:
 * the rows stay linear, and each of the others ends with its share of what is taken out less its share of this
 */
function askLessOf(view: BalanceView, listing: Listing, direct: Asked): void {
    for (const { entity, items } of listing.values()) {
        const place = nodeKeyOf(view.edges_of.get(entity)![0].to);
        const set = items.filter(({ item }) => isListedOutput(view, entity, item) && sharesRest(view, place, item));
        if (set.length === 0) continue;
        containerFillersOf(view, place, item => handOf(view, entity, item), set.map(({ item, count: hands }) => ({ item, count: hands.multiply(-1) })), listing, direct, []);
    }
}

/** The balance of a cycle: what every edge moves and every machine makes for what the target's edges move */
export function balanceOf(facts: PlannerFacts, graph: PlannerGraph, seed: BalanceSeed): Balance {
    const view = viewOf(facts, graph, seed);
    return seed.counts === "destroyed" ? balanceDestroyed(view, seed) : balanceMade(view, seed);
}

/** The cycles of the window cycle: the lcm of the denominators of every hand a cycle, those of `ignored_items` left out */
export function windowCycleCyclesOf(transfers: readonly BalancedTransfer[], ignored_items: readonly ItemRef[] = []): number {
    return transfers.flatMap(it => it.items).filter(it => !ignored_items.some(item => sameItem(item, it.item)))
        .reduce((cycles, it) => lcm(cycles, it.count.get_denominator), 1);
}
