import { chestName } from "../common/entity-types";
import { FactorioDataService } from "../data/factorio-data-service";
import { ITEM_QUALITIES, ItemSet, itemRef, type ItemRef } from "../data/item-ref";
import { filterRowsOf } from "./belt-buffer";
import { chestAcceptsItem, type ContainerSlotsLookup } from "./chest-acceptance";
import { containerSupplyMessage, type ContainerSupplyReason } from "./chest-filters";
import { filtersExclude } from "./inserter-filters";
import { recipeForItemTransfers } from "./output-transfer";
import { removedCargoProblem } from "./removed-cargo";
import type { BeltConfig, ChestConfig } from "./schema";
import type { MachineConfiguration, MiningDrillConfig } from "./schema-entities";

/**
 * Where the items of a container come from.
 * - `itself`: supplies its own items without end.
 * - `sourced`: holds only what a source puts in and its slots accept (`mayEnter`).
 * - `nothing`: its settings supply nothing.
 */
export type ContainerSupply =
    | { kind: "itself"; gives: ItemSet }
    | { kind: "sourced"; mayEnter: (item: ItemRef) => boolean }
    | { kind: "nothing" };

export interface InfinitySupplyRow {
    item: ItemRef;
    count?: number;
    mode?: string;
}

const ANY_ITEM: ItemRef = { name: "", quality: "normal" };
const anyItem = () => true;

/** Plain container that accepts any item and must be filled by the build. */
export const PLAIN_SUPPLY: ContainerSupply = { kind: "sourced", mayEnter: anyItem };

/** Whether an infinity filter row maintains stock. An omitted count defaults to 0, and "at-most" supplies nothing. */
function infinityRowSupplies(row: InfinitySupplyRow): boolean {
    return row.mode !== "at-most" && (row.count ?? 0) > 0;
}

/** Supply kind of an infinity chest from its filter rows and unfiltered-removal setting. */
export function infinitySupply(rows: readonly InfinitySupplyRow[], removes_rest: boolean): ContainerSupply {
    const gives = new ItemSet(rows.filter(infinityRowSupplies).map(row => row.item));
    if (gives.size > 0) return { kind: "itself", gives };
    // With no rows and removal off, an infinity chest keeps what a belt pickup brings (`belt-buffer.ts`).
    return removes_rest || rows.length > 0 ? { kind: "nothing" } : PLAIN_SUPPLY;
}

/** Supply kind of a configured container. `mayEnter` delegates to `chestAcceptsItem`. */
export function supplyOfChest(chest: ChestConfig, containerSlots?: ContainerSlotsLookup): ContainerSupply {
    if (chest.type === "infinity-chest") {
        return infinitySupply(
            filterRowsOf(chest).map(row => ({ item: row.item_name, count: row.request_count })),
            chest.remove_unfiltered_items === true,
        );
    }
    if (chest.type === "rocket-silo" && chest.remove_cargo === true) return { kind: "nothing" };
    return { kind: "sourced", mayEnter: item => chestAcceptsItem(chest, item, containerSlots) };
}

/** Whether a sourced container can accept at least one item when an incoming move's items are unknown. */
export function chestAcceptsAny(chest: ChestConfig, supply: ContainerSupply): boolean {
    if (supply.kind !== "sourced") return false;
    if (supply.mayEnter(ANY_ITEM)) return true;
    if (chest.type === "buffer-chest") return supply.mayEnter(chest.item_filter);
    if ("slot_filters" in chest && chest.slot_filters !== undefined) {
        return chest.slot_filters.some(filter => filter.item !== undefined && supply.mayEnter(filter.item));
    }
    return false;
}

export interface SupplyContainer {
    supply: ContainerSupply;
    /** Whether at least one item can enter when a move's items are unknown; defaults to true. */
    accepts_any?: boolean;
}

/** One item transfer into or out of a container; `from` is null for a belt, machine, or drill. */
export interface SupplyMove {
    from: number | null;
    to: number | null;
    /** Items this move can bring when known; omitted when unknown. */
    items?: readonly ItemRef[];
    /** Optional inserter filter predicate applied when propagating items from an upstream container. */
    lets?: (item: ItemRef) => boolean;
}

export interface MachineSupplyMeta {
    burner_fuel_categories?: readonly string[];
    allowed_effects?: string | readonly string[];
}

/** Transitive closure of items with every item they can spoil into at the same quality. */
export function withSpoilResults(
    items: readonly ItemRef[],
    spoilOf: (name: string) => string | undefined,
): ItemRef[] {
    const out = new ItemSet();
    for (const start of items) {
        for (let current: ItemRef | null = start; current !== null && !out.has(current);) {
            out.add(current);
            const next = spoilOf(current.name);
            current = next === undefined ? null : itemRef(next, current.quality);
        }
    }
    return [...out];
}

/**
 * Items an inserter may pick up from a crafting machine, or `undefined` when the full set is not certain
 * (unknown prototype, or a burner machine whose burnt-fuel results are not in the game data).
 * Counts recipe results (plus higher qualities when quality effects are allowed) and spoilage from results or ingredients.
 */
export function machinePossibleItems(
    results: readonly ItemRef[],
    ingredients: readonly ItemRef[],
    meta: MachineSupplyMeta | null | undefined,
    spoilOf: (name: string) => string | undefined,
): ItemRef[] | undefined {
    if (meta === null || meta === undefined) return undefined;
    if ((meta.burner_fuel_categories?.length ?? 0) > 0) return undefined;
    const allows_quality = Array.isArray(meta.allowed_effects)
        ? meta.allowed_effects.includes("quality")
        : meta.allowed_effects === "quality";
    const out = new ItemSet();
    for (const result of results) {
        const start_index = ITEM_QUALITIES.indexOf(result.quality);
        const qualities = allows_quality && start_index >= 0 ? ITEM_QUALITIES.slice(start_index) : [result.quality];
        for (const quality of qualities) {
            for (const item of withSpoilResults([itemRef(result.name, quality)], spoilOf)) out.add(item);
        }
    }
    for (const ingredient of ingredients) {
        const spoiled = spoilOf(ingredient.name);
        if (spoiled !== undefined) {
            for (const item of withSpoilResults([itemRef(spoiled, ingredient.quality)], spoilOf)) out.add(item);
        }
    }
    return [...out];
}

export interface UnsourcedContainer {
    id: number;
    kind: "sourced" | "nothing";
    reason?: Extract<ContainerSupplyReason, "closed-slots" | "slots-reject">;
}

function itemsEnter(entry: SupplyContainer, items: readonly ItemRef[] | undefined): boolean {
    const { supply } = entry;
    if (supply.kind !== "sourced") return false;
    if (items !== undefined) return items.some(item => supply.mayEnter(item));
    return entry.accepts_any !== false;
}

/**
 * Containers that something empties and that have no supply: nothing in the build fills them (chains and rings
 * included), their slots accept nothing that is brought, or they remove what they get. Of a chain only the first
 * unsourced container is named; of a ring every member is named.
 */
export function unsourcedContainers(
    containers: ReadonlyMap<number, SupplyContainer>,
    moves: readonly SupplyMove[],
    spoilOf?: (name: string) => string | undefined,
): UnsourcedContainer[] {
    const expand = (items: Iterable<ItemRef>): ItemSet =>
        new ItemSet(spoilOf ? withSpoilResults([...items], spoilOf) : items);
    const sourced = new Set<number>();
    // Known items reaching each sourced container; null means at least one incoming source has unknown items.
    const held = new Map<number, ItemSet | null>();
    for (const [id, { supply }] of containers) {
        if (supply.kind === "itself") {
            sourced.add(id);
            held.set(id, expand(supply.gives));
        }
    }

    const moveItems = (move: SupplyMove): readonly ItemRef[] | undefined => {
        if (move.items !== undefined) return move.items;
        if (move.from === null) return undefined;
        const from_held = held.get(move.from);
        if (from_held === undefined || from_held === null) return undefined;
        return move.lets ? [...from_held].filter(move.lets) : [...from_held];
    };

    for (let changed = true; changed;) {
        changed = false;
        for (const move of moves) {
            if (move.to === null) continue;
            const entry = containers.get(move.to);
            if (entry === undefined || entry.supply.kind !== "sourced") continue;
            if (move.from !== null && !sourced.has(move.from)) continue;
            const items = moveItems(move);
            if (!itemsEnter(entry, items)) continue;
            if (!sourced.has(move.to)) {
                sourced.add(move.to);
                changed = true;
            }
            const current = held.get(move.to);
            if (current === null) continue;
            if (items === undefined) {
                held.set(move.to, null);
                changed = true;
            } else {
                const target = current ?? new ItemSet();
                const before = target.size;
                for (const item of items) {
                    if (!entry.supply.mayEnter(item)) continue;
                    for (const held_item of expand([item])) target.add(held_item);
                }
                if (current === undefined || target.size !== before) {
                    held.set(move.to, target);
                    changed = true;
                }
            }
        }
    }

    const takers = (id: number) => moves.filter(move => move.from === id);
    const open = [...containers.keys()].filter(id => !sourced.has(id) && takers(id).length > 0);
    if (open.length === 0) return [];

    const hasIncoming = (id: number): boolean => {
        const entry = containers.get(id)!;
        return moves.some(move => {
            if (move.to !== id || move.from === null || !containers.has(move.from)) return false;
            // A move from a removing container still links a downstream container behind it so only the removing one is named.
            if (containers.get(move.from)!.supply.kind === "nothing") return true;
            return itemsEnter(entry, moveItems(move));
        });
    };

    const reach = (starts: readonly number[]): Set<number> => {
        const seen = new Set<number>();
        const pending = [...starts];
        for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
            for (const { to } of takers(id)) {
                if (to !== null && !seen.has(to)) {
                    seen.add(to);
                    pending.push(to);
                }
            }
        }
        return seen;
    };

    const reasonOf = (id: number): UnsourcedContainer["reason"] => {
        const entry = containers.get(id)!;
        if (entry.supply.kind !== "sourced") return undefined;
        if (entry.accepts_any === false) return "closed-slots";
        const rejected_real_feed = moves.some(move => {
            if (move.to !== id) return false;
            if (move.from !== null && !sourced.has(move.from)) return false;
            const items = moveItems(move);
            return items === undefined || items.length > 0;
        });
        return rejected_real_feed ? "slots-reject" : undefined;
    };

    const first = open.filter(id => containers.get(id)!.supply.kind === "nothing" || !hasIncoming(id));
    const behind = reach(first);
    const rings = open.filter(id => !first.includes(id) && !behind.has(id) && reach([id]).has(id));
    return [...first, ...rings].map(id => {
        const kind = containers.get(id)!.supply.kind as "sourced" | "nothing";
        const reason = reasonOf(id);
        return { id, kind, ...(reason !== undefined && { reason }) };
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

function safeSpoilOf(): (name: string) => string | undefined {
    try {
        const fields = FactorioDataService.getAllItemPrototypeFields();
        return name => (Object.prototype.hasOwnProperty.call(fields, name) ? fields[name]?.spoil_result : undefined);
    } catch {
        return () => undefined;
    }
}

function machineResultItems(
    machine: NonNullable<ContainerSupplyConfig["machines"]>[number] | undefined,
    spoilOf: (name: string) => string | undefined,
): ItemRef[] | undefined {
    if (machine?.recipe === undefined) return undefined;
    try {
        const meta = machine.prototype ? FactorioDataService.findCraftingMachine(machine.prototype) : null;
        const recipe = recipeForItemTransfers(machine.recipe);
        const results = recipe.results.filter(result => result.type !== "fluid").map(result => result.name);
        const ingredients = recipe.ingredients.filter(ingredient => ingredient.type !== "fluid").map(ingredient => ingredient.name);
        return machinePossibleItems(results, ingredients, meta, spoilOf);
    } catch {
        return undefined;
    }
}

function drillMinedItems(drill: Pick<MiningDrillConfig, "mined_item_name">): ItemRef[] | undefined {
    try {
        return [itemRef(FactorioDataService.getResourceOrThrow(drill.mined_item_name.name).minable.result, drill.mined_item_name.quality)];
    } catch {
        return undefined;
    }
}

function inserterFilterPredicate(inserter: ContainerSupplyInserter): ((item: ItemRef) => boolean) | undefined {
    if (!inserter.filters?.length) return undefined;
    const filter_cfg = { filters: [...inserter.filters], filter_mode: inserter.filter_mode as "whitelist" | "blacklist" | undefined };
    return item => !filtersExclude(filter_cfg, item);
}

function chestLabelOf(chest: ChestConfig): string {
    return chest.type === "infinity-chest" ? `Infinity chest ${chest.id}` : chestName(chest.type, chest.id);
}

/**
 * Refusal text when a configuration empties a container that nothing fills or whose settings supply nothing,
 * or null when every emptied container is supplied.
 */
export function unsourcedContainersProblem(config: ContainerSupplyConfig): string | null {
    const chests = config.chests ?? [];
    if (chests.length === 0) return null;
    const spoilOf = safeSpoilOf();
    const chest_by_id = new Map(chests.map(chest => [chest.id, chest]));
    const containers = new Map<number, SupplyContainer>();
    for (const chest of chests) {
        const supply = supplyOfChest(chest);
        containers.set(chest.id, { supply, accepts_any: chestAcceptsAny(chest, supply) });
    }

    const drills = config.drills === undefined ? [] : "configs" in config.drills ? config.drills.configs : config.drills;
    const machines = config.machines ?? [];
    const machine_by_id = new Map(machines.map(machine => [machine.id, machine]));
    const chestOf = (end: { type: string; id: number }) => (end.type === "chest" ? end.id : null);

    const moves: SupplyMove[] = [
        ...config.inserters.map((inserter): SupplyMove => {
            const from = chestOf(inserter.source);
            const to = chestOf(inserter.sink);
            const lets = inserterFilterPredicate(inserter);
            let items: readonly ItemRef[] | undefined;
            if (inserter.source.type === "belt") {
                const belt = config.belts?.find(entry => entry.id === inserter.source.id);
                if (belt?.lanes.some(lane => lane.ingredient !== null)) {
                    const raw = belt.lanes.flatMap(lane => lane.ingredient === null ? [] : [lane.ingredient]);
                    const possible = withSpoilResults(raw, spoilOf);
                    items = lets ? possible.filter(lets) : possible;
                }
            } else if (inserter.source.type === "machine") {
                const results = machineResultItems(machine_by_id.get(inserter.source.id), spoilOf);
                if (results !== undefined) items = lets ? results.filter(lets) : results;
            } else if (from !== null) {
                const src_chest = chest_by_id.get(from);
                if (src_chest?.type === "buffer-chest") {
                    const possible = withSpoilResults([src_chest.item_filter], spoilOf);
                    items = lets ? possible.filter(lets) : possible;
                }
            }
            return { from, to, ...(items !== undefined && { items }), ...(lets !== undefined && { lets }) };
        }),
        ...machines.flatMap((machine): SupplyMove[] => {
            if (machine.result_target?.type !== "chest") return [];
            const items = machineResultItems(machine, spoilOf);
            return [{ from: null, to: machine.result_target.id, ...(items !== undefined && { items }) }];
        }),
        ...drills.flatMap((drill): SupplyMove[] => {
            if (drill.target.type !== "chest") return [];
            const items = drillMinedItems(drill);
            return [{ from: null, to: drill.target.id, ...(items !== undefined && { items }) }];
        }),
    ];

    const result_target_chests = new Set(
        machines.flatMap(machine => machine.result_target?.type === "chest" ? [machine.result_target.id] : []),
    );
    const unsourced = unsourcedContainers(containers, moves, spoilOf).filter(({ id, kind }) => {
        const chest = chest_by_id.get(id)!;
        // Let the simulator/feasibility check keep its more exact message for a machine placing results into an infinity or mismatched buffer chest.
        if (result_target_chests.has(id) && (chest.type === "infinity-chest" && kind === "nothing" || chest.type === "buffer-chest")) return false;
        return true;
    });
    if (unsourced.length === 0) return null;
    return unsourced.map(({ id, kind, reason }) => {
        const chest = chest_by_id.get(id)!;
        if (chest.type === "rocket-silo" && kind === "nothing") {
            const silo_problem = removedCargoProblem(config.inserters, id);
            if (silo_problem !== null) return silo_problem;
        }
        const final_reason: ContainerSupplyReason | undefined = reason
            ?? (chest.type === "infinity-chest" && kind === "sourced" ? "empty-infinity" : undefined);
        return containerSupplyMessage(chestLabelOf(chest), kind, final_reason);
    }).join(" ");
}
