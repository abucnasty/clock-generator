import { chestName } from "../common/entity-types";
import { groupBy } from "../common/group-by";
import { loopMembership } from "../common/strong-components";
import { FactorioDataService } from "../data/factorio-data-service";
import { ITEM_QUALITIES, ItemMap, ItemSet, itemRef, type ItemRef } from "../data/item-ref";
import { filterRowsOf } from "./belt-buffer";
import { chestAcceptsItem, type ContainerSlotsLookup } from "./chest-acceptance";
import { containerSupplyMessage, type ContainerSupplyReason } from "./chest-filters";
import { filtersExclude } from "./inserter-filters";
import { recipeForItemTransfers } from "./output-transfer";
import { removedCargoProblem } from "./removed-cargo";
import type { BeltConfig, ChestConfig } from "./schema";
import type { MachineConfiguration, MiningDrillConfig } from "./schema-entities";

/**
 * Where the items of a container come from: itself without end, the build as far as `mayEnter` lets them in, or nowhere.
 * `when_empty` and `when_rejected` are the reasons of a container that has more exact ones than the general texts.
 */
export type ContainerSupply =
    | { kind: "itself"; gives: ItemSet }
    | { kind: "sourced"; mayEnter: (item: ItemRef) => boolean; when_empty?: ContainerSupplyReason; when_rejected?: ContainerSupplyReason }
    | { kind: "nothing"; reason?: ContainerSupplyReason };

export interface InfinitySupplyRow {
    item: ItemRef;
    count?: number;
    mode?: string;
}

/** Stands for every item that the build does not name */
export const OTHER_ITEM: ItemRef = { name: "", quality: "normal" };

/** A container that takes any item */
export const PLAIN_SUPPLY = { kind: "sourced", mayEnter: () => true } satisfies ContainerSupply;

/** The supply of an infinity chest. A row without a count has 0, and one that is "at most" supplies nothing. */
export function infinitySupply(rows: readonly InfinitySupplyRow[], removes_rest: boolean): ContainerSupply {
    const gives = new ItemSet(rows.filter(r => r.mode !== "at-most" && (r.count ?? 0) > 0).map(r => r.item));
    if (gives.size > 0) return { kind: "itself", gives };
    if (rows.length > 0) return { kind: "nothing", ...(rows.every(r => r.mode === "at-most") && { reason: "at-most" }) };
    // With no rows and removal off, an infinity chest keeps what a belt pickup brings (`belt-buffer.ts`).
    return removes_rest ? { kind: "nothing" } : { ...PLAIN_SUPPLY, when_empty: "empty-infinity" };
}

/** The supply of a configured container. What may enter is the rule of `chestAcceptsItem`. */
export function supplyOfChest(chest: ChestConfig, containerSlots?: ContainerSlotsLookup): ContainerSupply {
    if (chest.type === "infinity-chest") {
        return infinitySupply(
            filterRowsOf(chest).map(r => ({ item: r.item_name, count: r.request_count })),
            chest.remove_unfiltered_items === true,
        );
    }
    if (chest.type === "rocket-silo" && chest.remove_cargo === true) return { kind: "nothing" };
    return {
        kind: "sourced",
        mayEnter: item => chestAcceptsItem(chest, item, containerSlots),
        ...(chest.type === "rocket-silo" && { when_empty: "empty-silo" }),
        ...(chest.type === "buffer-chest" && { when_rejected: "item-reject" }),
    };
}

/** What brings items that the clock does not have, and the entity they come from where one is known */
interface UnsimulatedOrigin {
    reason: Extract<ContainerSupplyReason, "unsimulated-source" | "unsimulated-belt-item" | "unsimulated-drill-item" | "unknown-source">;
    source_entity?: number;
}

/** One way for items into or out of a container. A source that is no container brings `brings`, or any item without it. */
export interface SupplyMove {
    from: number | null;
    to: number | null;
    brings?: Iterable<ItemRef>;
    lets?: (item: ItemRef) => boolean;
    /** Set where the clock does not have this move */
    unsimulated?: UnsimulatedOrigin;
}

/**
 * The moves of an inserter that takes from a belt with known items. Where its filter leaves none of them, something else must
 * come along the belt that the clock does not simulate, which a second move stands for.
 */
export function beltPickupMoves(move: SupplyMove, items: readonly ItemRef[], belt: number): SupplyMove[] {
    const { to, lets } = move;
    const taken: SupplyMove = { ...move, brings: items };
    return lets === undefined || items.some(lets) ? [taken]
        : [taken, { from: null, to, lets, unsimulated: { reason: "unsimulated-belt-item", source_entity: belt } }];
}

export interface MachineSupplyMeta {
    burner_fuel_categories?: readonly string[];
    allowed_effects?: string | readonly string[];
}

type SpoilResultOf = (name: string) => string | undefined;

/** The items and all that they can spoil into, at the same quality */
export function withSpoilResults(items: Iterable<ItemRef>, spoilOf: SpoilResultOf): ItemRef[] {
    const out = new ItemSet();
    for (const start of items) {
        for (let cur: ItemRef | null = start; cur !== null && !out.has(cur);) {
            out.add(cur);
            const next = spoilOf(cur.name);
            cur = next === undefined ? null : itemRef(next, cur.quality);
        }
    }
    return [...out];
}

/** The item at each quality above its own */
export function higherQualitiesOf({ name, quality }: ItemRef): ItemRef[] {
    const at = ITEM_QUALITIES.indexOf(quality);
    return at < 0 ? [] : ITEM_QUALITIES.slice(at + 1).map(higher => itemRef(name, higher));
}

/**
 * Items an inserter may pick up from a crafting machine, or `undefined` when uncertain (unknown prototype or burner
 * machine whose burnt-fuel results are absent from game data). Includes higher qualities when allowed, plus spoilage.
 */
export function machinePossibleItems(
    results: readonly ItemRef[],
    ingredients: readonly ItemRef[],
    meta: MachineSupplyMeta | null | undefined,
    spoilOf: SpoilResultOf,
): ItemRef[] | undefined {
    if (!meta || (meta.burner_fuel_categories?.length ?? 0) > 0) return undefined;
    const higher = [meta.allowed_effects ?? []].flat().includes("quality") ? results.flatMap(higherQualitiesOf) : [];
    const spoiled = ingredients.flatMap(({ name, quality }) => {
        const result = spoilOf(name);
        return result === undefined ? [] : [itemRef(result, quality)];
    });
    return withSpoilResults([...results, ...higher, ...spoiled], spoilOf);
}

export interface UnsourcedContainer {
    id: number;
    kind: "sourced" | "nothing";
    reason?: ContainerSupplyReason;
    source_entity?: number;
}

/**
 * The containers that are emptied and that the clock has no supply for: the first of a chain, and each of a ring.
 *
 * Items go along the moves until nothing changes, first along those that the clock has. What is then empty is refused. The
 * other moves follow only to tell why: an item that arrives now keeps the origin that the clock does not simulate.
 * `named` are the items that a filter or a slot tells apart. `OTHER_ITEM` stands for all others, so the items are finite.
 */
export function unsourcedContainers(
    containers: ReadonlyMap<number, ContainerSupply>,
    moves: readonly SupplyMove[],
    named: Iterable<ItemRef> = [],
    spoilOf: SpoilResultOf = () => undefined,
): UnsourcedContainer[] {
    const all_items = withSpoilResults([OTHER_ITEM, ...named, ...[...containers.values()].flatMap(s => s.kind === "itself" ? [...s.gives] : []),
        ...moves.flatMap(m => [...m.brings ?? []])], spoilOf);
    /** The items in each container, with null for one that the clock has */
    const held = new Map([...containers].map(([id, supply]) =>
        [id, new ItemMap<UnsimulatedOrigin | null>(supply.kind === "itself" ? withSpoilResults(supply.gives, spoilOf).map(item => [item, null]) : [])]));
    const isContainer = (id: number | null): id is number => id !== null && containers.has(id);
    const itemsAtSource = ({ from, brings }: SupplyMove): Iterable<ItemRef> =>
        isContainer(from) ? held.get(from)!.keys() : brings === undefined ? all_items : withSpoilResults(brings, spoilOf);
    const arrives = ({ to, lets }: SupplyMove, item: ItemRef): boolean => {
        const supply = to === null ? undefined : containers.get(to);
        return supply?.kind === "sourced" && (lets === undefined || lets(item)) && supply.mayEnter(item);
    };

    const follow = (followed: readonly SupplyMove[]) => {
        const changed = new Set(containers.keys());
        const put = (move: SupplyMove, item: ItemRef, origin: UnsimulatedOrigin | null) => {
            if (!arrives(move, item)) return;
            const inside = held.get(move.to!)!;
            for (const result of withSpoilResults([item], spoilOf)) {
                const before = inside.get(result);
                // an origin with a known entity replaces one without
                if (before !== undefined && (before === null || before.source_entity !== undefined || origin?.source_entity === undefined)) continue;
                inside.set(result, origin);
                changed.add(move.to!);
            }
        };
        const out_of = groupBy(followed, move => isContainer(move.from) ? move.from : null);
        for (const move of out_of.get(null) ?? []) for (const item of itemsAtSource(move)) put(move, item, move.unsimulated ?? null);
        // a container that changes again comes back at the end of the set
        for (const id of changed) {
            changed.delete(id);
            for (const move of out_of.get(id) ?? []) for (const [item, origin] of held.get(id)!) put(move, item, move.unsimulated ?? origin);
        }
    };

    follow(moves.filter(move => move.unsimulated === undefined));
    const emptied = new Set(moves.map(move => move.from));
    const open = [...containers.keys()].filter(id => emptied.has(id) && held.get(id)!.size === 0);
    if (open.length === 0) return [];
    follow(moves);

    // An open container stands behind another one that could pass items on to it, and behind each that supplies nothing.
    const is_open = new Set<number | null>(open);
    const links = moves.flatMap(move => is_open.has(move.from) && is_open.has(move.to)
        && (containers.get(move.from!)!.kind === "nothing" || all_items.some(item => arrives(move, item))) ? [{ from: move.from!, to: move.to! }] : []);
    const has_link = new Set(links.map(link => link.to));
    const first = open.filter(id => containers.get(id)!.kind === "nothing" || !has_link.has(id));
    const links_from = groupBy(links, link => link.from);
    const behind = new Set(first);
    for (const id of behind) for (const { to } of links_from.get(id) ?? []) behind.add(to);
    const loops = loopMembership(links);
    const rings = open.filter(id => loops.has(id) && !behind.has(id));

    const moves_into = groupBy(moves, move => move.to);
    return [...first, ...rings].map((id): UnsourcedContainer => {
        const supply = containers.get(id)!;
        if (supply.kind !== "sourced") return { id, kind: "nothing", ...(supply.kind === "nothing" && supply.reason && { reason: supply.reason }) };
        const because = (reason?: ContainerSupplyReason): UnsourcedContainer => ({ id, kind: "sourced", ...(reason && { reason }) });
        if (!all_items.some(supply.mayEnter)) return because("closed-slots");
        const into = moves_into.get(id) ?? [];
        if (held.get(id)!.size === 0) {
            const is_brought = into.some(move => [...itemsAtSource(move)].some(item => move.lets === undefined || move.lets(item)));
            return because(is_brought ? supply.when_rejected ?? "slots-reject" : supply.when_empty);
        }
        // what fills it directly comes before what fills a container further up
        const direct = into.flatMap(move => move.unsimulated && [...itemsAtSource(move)].some(item => arrives(move, item)) ? [move.unsimulated] : []);
        const origin = [...direct, ...held.get(id)!.values()].find(found => found?.source_entity !== undefined);
        return origin ? { ...because(origin.reason), source_entity: origin.source_entity } : because("unknown-source");
    });
}

interface ContainerSupplyInserter {
    source: { type: string; id: number };
    sink: { type: string; id: number };
    filters?: readonly ItemRef[];
    filter_mode?: string;
}

export interface ContainerSupplyConfig {
    chests?: readonly ChestConfig[];
    inserters: readonly ContainerSupplyInserter[];
    belts?: readonly Pick<BeltConfig, "id" | "lanes">[];
    machines?: readonly { id: number; prototype?: string; recipe?: MachineConfiguration["recipe"]; result_target?: MachineConfiguration["result_target"] }[];
    drills?: readonly Pick<MiningDrillConfig, "id" | "mined_item_name" | "target">[]
        | { configs: readonly Pick<MiningDrillConfig, "id" | "mined_item_name" | "target">[] };
}

function safeSpoilOf(): SpoilResultOf {
    try {
        const fields = FactorioDataService.getAllItemPrototypeFields();
        return name => (Object.prototype.hasOwnProperty.call(fields, name) ? fields[name]?.spoil_result : undefined);
    } catch { return () => undefined; }
}

function machineResultItems(
    machine: NonNullable<ContainerSupplyConfig["machines"]>[number] | undefined,
    spoilOf: SpoilResultOf,
): ItemRef[] | undefined {
    if (machine?.recipe === undefined) return undefined;
    try {
        const meta = machine.prototype ? FactorioDataService.findCraftingMachine(machine.prototype) : null;
        const recipe = recipeForItemTransfers(machine.recipe);
        const itemsOf = (list: typeof recipe.results) => list.filter(e => e.type !== "fluid").map(e => e.name);
        return machinePossibleItems(itemsOf(recipe.results), itemsOf(recipe.ingredients), meta, spoilOf);
    } catch { return undefined; }
}

function drillMinedItems(drill: Pick<MiningDrillConfig, "mined_item_name">): ItemRef[] | undefined {
    try {
        return [itemRef(FactorioDataService.getResourceOrThrow(drill.mined_item_name.name).minable.result, drill.mined_item_name.quality)];
    } catch { return undefined; }
}

/** The refusal of a configuration that empties containers without a supply, or null where each has one */
export function unsourcedContainersProblem(config: ContainerSupplyConfig): string | null {
    const { chests = [], inserters, belts = [], machines = [] } = config;
    if (chests.length === 0) return null;
    const drills = config.drills === undefined ? [] : "configs" in config.drills ? config.drills.configs : config.drills;
    const spoilOf = safeSpoilOf();
    const chest_by_id = new Map(chests.map(c => [c.id, c]));
    const machine_by_id = new Map(machines.map(m => [m.id, m]));
    const belt_items = new Map(belts.map(b => [b.id, b.lanes.flatMap(l => l.ingredient ? [l.ingredient] : [])]));
    const named = [
        ...chests.flatMap(c => c.type === "buffer-chest" ? [c.item_filter]
            : "slot_filters" in c ? (c.slot_filters ?? []).flatMap(s => s.item ? [s.item] : []) : []),
        ...inserters.flatMap(i => i.filters ?? []),
    ];

    const chestOf = ({ type, id }: { type: string; id: number }) => (type === "chest" ? id : null);
    const inserterMoves = ({ source, sink, filters = [], filter_mode }: ContainerSupplyInserter): SupplyMove[] => {
        const filter = { filters: [...filters], filter_mode: filter_mode as "whitelist" | "blacklist" | undefined };
        const move: SupplyMove = { from: chestOf(source), to: chestOf(sink), ...(filters.length > 0 && { lets: item => !filtersExclude(filter, item) }) };
        if (source.type === "machine") return [{ ...move, brings: machineResultItems(machine_by_id.get(source.id), spoilOf) }];
        const items = source.type === "belt" ? belt_items.get(source.id) : undefined;
        return items?.length ? beltPickupMoves(move, items, source.id) : [move];
    };
    const moves: SupplyMove[] = [
        ...inserters.flatMap(inserterMoves),
        ...machines.flatMap(m => m.result_target?.type === "chest" ? [{ from: null, to: m.result_target.id, brings: machineResultItems(m, spoilOf) }] : []),
        ...drills.flatMap(d => d.target.type === "chest" ? [{ from: null, to: d.target.id, brings: drillMinedItems(d) }] : []),
    ];

    // `validateConfig` refuses these with more exact words: "Machine 1 places its results into infinity chest 2. The clock generator cannot clock that yet."
    const result_targets = new Set(machines.flatMap(m => m.result_target?.type === "chest" ? [m.result_target.id] : []));
    const problems = unsourcedContainers(new Map(chests.map(c => [c.id, supplyOfChest(c)])), moves, named, spoilOf).flatMap(({ id, kind, reason, source_entity }) => {
        const { type } = chest_by_id.get(id)!;
        if (result_targets.has(id) && (type === "buffer-chest" || type === "infinity-chest" && kind === "nothing")) return [];
        const silo_problem = type === "rocket-silo" && kind === "nothing" ? removedCargoProblem(inserters, id) : null;
        const name = type === "infinity-chest" ? `Infinity chest ${id}` : chestName(type, id);
        return [silo_problem ?? containerSupplyMessage(name, kind, reason, source_entity === undefined ? undefined : `Belt ${source_entity}`)];
    });
    return problems.length > 0 ? problems.join(" ") : null;
}
