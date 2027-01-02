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

/** Where a container's items come from: itself (infinite), sourced (from the build via `mayEnter`), or nothing. */
export type ContainerSupply =
    | { kind: "itself"; gives: ItemSet }
    | { kind: "sourced"; mayEnter: (item: ItemRef) => boolean }
    | { kind: "nothing" };

export interface InfinitySupplyRow {
    item: ItemRef;
    count?: number;
    mode?: string;
}

/** Sentinel standing for any item not explicitly named in a build's finite universe U. */
export const OTHER_ITEM: ItemRef = { name: "", quality: "normal" };

/** Plain container that accepts any item and must be filled by the build. */
export const PLAIN_SUPPLY: ContainerSupply = { kind: "sourced", mayEnter: () => true };

/** Supply kind of an infinity chest. An omitted count defaults to 0, and "at-most" supplies nothing. */
export function infinitySupply(rows: readonly InfinitySupplyRow[], removes_rest: boolean): ContainerSupply {
    const gives = new ItemSet(rows.filter(r => r.mode !== "at-most" && (r.count ?? 0) > 0).map(r => r.item));
    if (gives.size > 0) return { kind: "itself", gives };
    // With no rows and removal off, an infinity chest keeps what a belt pickup brings (`belt-buffer.ts`).
    return removes_rest || rows.length > 0 ? { kind: "nothing" } : PLAIN_SUPPLY;
}

/** Supply kind of a configured container. `mayEnter` delegates to `chestAcceptsItem`. */
export function supplyOfChest(chest: ChestConfig, containerSlots?: ContainerSlotsLookup): ContainerSupply {
    if (chest.type === "infinity-chest") {
        return infinitySupply(
            filterRowsOf(chest).map(r => ({ item: r.item_name, count: r.request_count })),
            chest.remove_unfiltered_items === true,
        );
    }
    if (chest.type === "rocket-silo" && chest.remove_cargo === true) return { kind: "nothing" };
    return { kind: "sourced", mayEnter: item => chestAcceptsItem(chest, item, containerSlots) };
}

export type UnsimulatedReason = "unsimulated-source" | "unsimulated-belt-item" | "unsimulated-drill-item";

/** One transfer into or out of a container. External sources (`from` absent from `containers`) bring `brings` (default: full U). */
export interface SupplyMove {
    from: number | null;
    to: number | null;
    brings?: Iterable<ItemRef>;
    lets?: (item: ItemRef) => boolean;
    simulated?: boolean;
    source_entity?: number;
    unsimulated_reason?: UnsimulatedReason;
}

export interface MachineSupplyMeta {
    burner_fuel_categories?: readonly string[];
    allowed_effects?: string | readonly string[];
}

/** Transitive closure of items with every item they can spoil into at the same quality. */
export function withSpoilResults(items: readonly ItemRef[], spoilOf: (name: string) => string | undefined): ItemRef[] {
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

/**
 * Items an inserter may pick up from a crafting machine, or `undefined` when uncertain (unknown prototype or burner
 * machine whose burnt-fuel results are absent from game data). Includes higher qualities when allowed, plus spoilage.
 */
export function machinePossibleItems(
    results: readonly ItemRef[],
    ingredients: readonly ItemRef[],
    meta: MachineSupplyMeta | null | undefined,
    spoilOf: (name: string) => string | undefined,
): ItemRef[] | undefined {
    if (!meta || (meta.burner_fuel_categories?.length ?? 0) > 0) return undefined;
    const allows_quality = Array.isArray(meta.allowed_effects)
        ? meta.allowed_effects.includes("quality")
        : meta.allowed_effects === "quality";
    const out = new ItemSet();
    for (const result of results) {
        const i = ITEM_QUALITIES.indexOf(result.quality);
        const qualities = allows_quality && i >= 0 ? ITEM_QUALITIES.slice(i) : [result.quality];
        for (const q of qualities) for (const item of withSpoilResults([itemRef(result.name, q)], spoilOf)) out.add(item);
    }
    for (const ing of ingredients) {
        const spoiled = spoilOf(ing.name);
        if (spoiled !== undefined) for (const item of withSpoilResults([itemRef(spoiled, ing.quality)], spoilOf)) out.add(item);
    }
    return [...out];
}

export interface UnsourcedContainer {
    id: number;
    kind: "sourced" | "nothing";
    reason?: Extract<
        ContainerSupplyReason,
        "closed-slots" | "slots-reject" | "unsimulated-source" | "unsimulated-belt-item" | "unsimulated-drill-item" | "unknown-source"
    >;
    source_entity?: number;
}

interface UnsimOrigin {
    reason: UnsimulatedReason | "unknown-source";
    source_entity?: number;
}

const refKey = (item: ItemRef): string => `${item.name}\0${item.quality}`;
const originOfMove = (move: SupplyMove): UnsimOrigin => move.source_entity !== undefined
    ? { reason: move.unsimulated_reason ?? "unsimulated-source", source_entity: move.source_entity }
    : { reason: "unknown-source" };

/** Nodes that belong to a directed cycle (SCC of size > 1 or self-loop), via iterative Tarjan. */
function cycleMembers(nodes: readonly number[], adj: ReadonlyMap<number, readonly number[]>, self_loop: ReadonlySet<number>): Set<number> {
    const index = new Map<number, number>();
    const low = new Map<number, number>();
    const stack: number[] = [];
    const on_stack = new Set<number>();
    const in_cycle = new Set<number>(self_loop);
    for (const root of nodes) {
        if (index.has(root)) continue;
        const frames: { node: number; next: number }[] = [{ node: root, next: 0 }];
        index.set(root, index.size);
        low.set(root, index.get(root)!);
        stack.push(root);
        on_stack.add(root);
        while (frames.length > 0) {
            const frame = frames[frames.length - 1];
            const out = adj.get(frame.node) ?? [];
            if (frame.next < out.length) {
                const to = out[frame.next++];
                if (!index.has(to)) {
                    index.set(to, index.size);
                    low.set(to, index.get(to)!);
                    stack.push(to);
                    on_stack.add(to);
                    frames.push({ node: to, next: 0 });
                } else if (on_stack.has(to)) {
                    low.set(frame.node, Math.min(low.get(frame.node)!, index.get(to)!));
                }
                continue;
            }
            frames.pop();
            if (frames.length > 0) {
                const parent = frames[frames.length - 1].node;
                low.set(parent, Math.min(low.get(parent)!, low.get(frame.node)!));
            }
            if (low.get(frame.node) === index.get(frame.node)) {
                const comp: number[] = [];
                let member: number;
                do {
                    member = stack.pop()!;
                    on_stack.delete(member);
                    comp.push(member);
                } while (member !== frame.node);
                if (comp.length > 1) for (const id of comp) in_cycle.add(id);
            }
        }
    }
    return in_cycle;
}

/**
 * Emptied containers without a simulated supply, solved as a least fixed point over a finite item universe U
 * (`named` + `gives` + `brings` + OTHER_ITEM, closed under spoiling). Run 1 uses simulated moves only; run 2 uses
 * all moves to separate unsimulated/unknown sources from slot rejections and ordinary empty containers.
 */
export function unsourcedContainers(
    containers: ReadonlyMap<number, ContainerSupply>,
    moves: readonly SupplyMove[],
    named: Iterable<ItemRef> = [],
    spoilOf?: (name: string) => string | undefined,
): UnsourcedContainer[] {
    const expand = (items: Iterable<ItemRef>): ItemSet =>
        new ItemSet(spoilOf ? withSpoilResults([...items], spoilOf) : items);

    const universe = expand([
        OTHER_ITEM,
        ...named,
        ...[...containers.values()].flatMap(s => s.kind === "itself" ? [...s.gives] : []),
        ...moves.flatMap(m => m.brings ? [...m.brings] : []),
    ]);
    const all_items = [...universe];
    const closure = new Map<string, ItemRef[]>(
        all_items.map(item => [refKey(item), spoilOf ? withSpoilResults([item], spoilOf) : [item]]),
    );
    const closureOf = (item: ItemRef): readonly ItemRef[] => closure.get(refKey(item)) ?? [item];

    const ext_brought = new Map<SupplyMove, ItemRef[]>();
    const moves_into = new Map<number, SupplyMove[]>();
    const taken_from = new Set<number>();
    for (const move of moves) {
        if (move.from !== null) taken_from.add(move.from);
        if (move.to !== null) {
            let list = moves_into.get(move.to);
            if (!list) moves_into.set(move.to, (list = []));
            list.push(move);
        }
        if (move.from === null || !containers.has(move.from)) {
            const raw = move.brings ? [...expand(move.brings)] : all_items;
            ext_brought.set(move, move.lets ? raw.filter(move.lets) : raw);
        }
    }

    const broughtBy = (move: SupplyMove, held: ReadonlyMap<number, ItemSet>): ItemRef[] => {
        const external = ext_brought.get(move);
        if (external !== undefined) return external;
        const src = held.get(move.from!);
        if (src === undefined) return [];
        const list = [...src];
        return move.lets ? list.filter(move.lets) : list;
    };
    const arrivesAt = (move: SupplyMove, held: ReadonlyMap<number, ItemSet>, supply: ContainerSupply): ItemRef[] =>
        supply.kind === "sourced" ? broughtBy(move, held).filter(supply.mayEnter) : [];

    const solve = (
        active: readonly SupplyMove[],
        baseline?: ReadonlyMap<number, ItemSet>,
    ): { held: Map<number, ItemSet>; origins?: Map<number, Map<string, UnsimOrigin>> } => {
        const held = new Map<number, ItemSet>();
        const origins = baseline ? new Map<number, Map<string, UnsimOrigin>>() : undefined;
        const out_of = new Map<number, SupplyMove[]>();
        const external_active: SupplyMove[] = [];
        for (const move of active) {
            if (move.to === null || containers.get(move.to)?.kind !== "sourced") continue;
            if (move.from === null || !containers.has(move.from)) external_active.push(move);
            else {
                let list = out_of.get(move.from);
                if (!list) out_of.set(move.from, (list = []));
                list.push(move);
            }
        }
        const queue: number[] = [];
        const in_queue = new Set<number>();
        const enqueue = (id: number) => {
            if (!in_queue.has(id)) { in_queue.add(id); queue.push(id); }
        };
        const recordItem = (to: number, item: ItemRef, src_origin?: UnsimOrigin) => {
            let target = held.get(to);
            if (!target) held.set(to, (target = new ItemSet()));
            const base = baseline?.get(to);
            let grew = false;
            for (const expanded of closureOf(item)) {
                if (!target.has(expanded)) { target.add(expanded); grew = true; }
                if (origins && src_origin && !base?.has(expanded)) {
                    const key = refKey(expanded);
                    let map = origins.get(to);
                    if (!map) origins.set(to, (map = new Map()));
                    const prev = map.get(key);
                    if (!prev || (prev.source_entity === undefined && src_origin.source_entity !== undefined)) {
                        map.set(key, src_origin);
                        grew = true;
                    }
                }
            }
            if (grew) enqueue(to);
        };

        for (const [id, s] of containers) {
            if (s.kind === "itself") { held.set(id, expand(s.gives)); enqueue(id); }
        }
        for (const move of external_active) {
            const supply = containers.get(move.to!)!;
            if (supply.kind !== "sourced") continue;
            const origin = move.simulated === false ? originOfMove(move) : undefined;
            for (const item of ext_brought.get(move)!) {
                if (supply.mayEnter(item)) recordItem(move.to!, item, origin);
            }
        }
        for (let head = 0; head < queue.length; head += 1) {
            const u = queue[head];
            in_queue.delete(u);
            const src = held.get(u);
            if (!src || src.size === 0) continue;
            const base_u = baseline?.get(u);
            const orig_u = origins?.get(u);
            for (const move of out_of.get(u) ?? []) {
                const supply = containers.get(move.to!)!;
                if (supply.kind !== "sourced") continue;
                const move_origin = move.simulated === false ? originOfMove(move) : undefined;
                for (const item of src) {
                    if ((move.lets && !move.lets(item)) || !supply.mayEnter(item)) continue;
                    const item_origin = move_origin ?? (!base_u?.has(item) ? orig_u?.get(refKey(item)) : undefined);
                    recordItem(move.to!, item, item_origin);
                }
            }
        }
        return { held, origins };
    };

    const sourcedIn = (held: ReadonlyMap<number, ItemSet>, id: number) => (held.get(id)?.size ?? 0) > 0;
    const { held: held1 } = solve(moves.filter(m => m.simulated !== false));
    const open = [...containers.keys()].filter(id => !sourcedIn(held1, id) && taken_from.has(id));
    if (open.length === 0) return [];

    const has_unsim = moves.some(m => m.simulated === false);
    const run2 = has_unsim ? solve(moves, held1) : { held: held1, origins: undefined };
    const { held: held2, origins: origins2 } = run2;

    const open_set = new Set(open);
    const canLink = (m: SupplyMove): boolean => {
        if (m.from === null || m.to === null || !open_set.has(m.from) || !open_set.has(m.to)) return false;
        if (containers.get(m.from)!.kind === "nothing") return true;
        const supply = containers.get(m.to)!;
        return supply.kind === "sourced" && all_items.some(item => (!m.lets || m.lets(item)) && supply.mayEnter(item));
    };

    const link_out = new Map<number, number[]>();
    const has_in = new Set<number>();
    const self_loop = new Set<number>();
    for (const m of moves) {
        if (!canLink(m)) continue;
        const u = m.from!;
        const v = m.to!;
        has_in.add(v);
        if (u === v) self_loop.add(u);
        let out = link_out.get(u);
        if (!out) link_out.set(u, (out = []));
        out.push(v);
    }

    const first = open.filter(id => containers.get(id)!.kind === "nothing" || !has_in.has(id));
    const first_set = new Set(first);
    const behind = new Set<number>();
    const pending = [...first];
    for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
        for (const next of link_out.get(id) ?? []) {
            if (!behind.has(next)) { behind.add(next); pending.push(next); }
        }
    }
    const in_cycle = cycleMembers(open, link_out, self_loop);
    const rings = open.filter(id => !first_set.has(id) && !behind.has(id) && in_cycle.has(id));

    return [...first, ...rings].map((id): UnsourcedContainer => {
        const supply = containers.get(id)!;
        if (supply.kind !== "sourced") return { id, kind: "nothing" };
        if (!all_items.some(supply.mayEnter)) return { id, kind: "sourced", reason: "closed-slots" };
        if (sourcedIn(held2, id)) {
            const unsim = (moves_into.get(id) ?? []).filter(m => m.simulated === false && arrivesAt(m, held2, supply).length > 0);
            const named_direct = unsim.find(m => m.source_entity !== undefined);
            if (named_direct) return { id, kind: "sourced", reason: named_direct.unsimulated_reason ?? "unsimulated-source", source_entity: named_direct.source_entity };
            const propagated = [...(origins2?.get(id)?.values() ?? [])];
            const named_prop = propagated.find(o => o.source_entity !== undefined);
            if (named_prop) return { id, kind: "sourced", reason: named_prop.reason, source_entity: named_prop.source_entity };
            if (unsim.length > 0 || propagated.length > 0) return { id, kind: "sourced", reason: "unknown-source" };
            return { id, kind: "sourced" };
        }
        return (moves_into.get(id) ?? []).some(m => broughtBy(m, held2).length > 0)
            ? { id, kind: "sourced", reason: "slots-reject" }
            : { id, kind: "sourced" };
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
    } catch { return () => undefined; }
}

function machineResultItems(
    machine: NonNullable<ContainerSupplyConfig["machines"]>[number] | undefined,
    spoilOf: (name: string) => string | undefined,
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

/**
 * Refusal text when a configuration empties a container that nothing fills or whose settings supply nothing,
 * or null when every emptied container is supplied.
 */
export function unsourcedContainersProblem(config: ContainerSupplyConfig): string | null {
    const chests = config.chests ?? [];
    if (chests.length === 0) return null;
    const spoilOf = safeSpoilOf();
    const chest_by_id = new Map(chests.map(c => [c.id, c]));
    const containers = new Map(chests.map(c => [c.id, supplyOfChest(c)]));
    const named: ItemRef[] = [
        ...chests.flatMap(c => c.type === "infinity-chest" ? filterRowsOf(c).map(r => r.item_name)
            : c.type === "buffer-chest" ? [c.item_filter]
                : "slot_filters" in c && c.slot_filters ? c.slot_filters.flatMap(s => s.item ? [s.item] : []) : []),
        ...(config.belts ?? []).flatMap(b => b.lanes.flatMap(l => l.ingredient ? [l.ingredient] : [])),
        ...config.inserters.flatMap(i => i.filters ?? []),
    ];

    const drills = config.drills === undefined ? [] : "configs" in config.drills ? config.drills.configs : config.drills;
    const machines = config.machines ?? [];
    const machine_by_id = new Map(machines.map(m => [m.id, m]));
    const chestOf = (end: { type: string; id: number }) => (end.type === "chest" && containers.has(end.id) ? end.id : null);

    const moves: SupplyMove[] = [
        ...config.inserters.flatMap((ins): SupplyMove[] => {
            const from = chestOf(ins.source);
            const to = chestOf(ins.sink);
            const lets = ins.filters?.length
                ? (item: ItemRef) => !filtersExclude({ filters: [...ins.filters!], filter_mode: ins.filter_mode as "whitelist" | "blacklist" | undefined }, item)
                : undefined;
            let brings: readonly ItemRef[] | undefined;
            let extra: SupplyMove | undefined;
            if (from === null) {
                if (ins.source.type === "belt") {
                    const items = config.belts?.find(b => b.id === ins.source.id)?.lanes.flatMap(l => l.ingredient ? [l.ingredient] : []) ?? [];
                    if (items.length > 0) {
                        brings = items;
                        if (to !== null && lets !== undefined && !items.some(lets)) {
                            extra = { from: null, to, lets, simulated: false, source_entity: ins.source.id, unsimulated_reason: "unsimulated-belt-item" };
                        }
                    }
                } else if (ins.source.type === "machine") {
                    brings = machineResultItems(machine_by_id.get(ins.source.id), spoilOf);
                }
            }
            const main: SupplyMove = { from, to, ...(brings !== undefined && { brings }), ...(lets !== undefined && { lets }) };
            return extra ? [main, extra] : [main];
        }),
        ...machines.flatMap((m): SupplyMove[] => {
            if (m.result_target?.type !== "chest") return [];
            const brings = machineResultItems(m, spoilOf);
            return [{ from: null, to: m.result_target.id, ...(brings !== undefined && { brings }) }];
        }),
        ...drills.flatMap((d): SupplyMove[] => {
            if (d.target.type !== "chest") return [];
            const brings = drillMinedItems(d);
            return [{ from: null, to: d.target.id, ...(brings !== undefined && { brings }) }];
        }),
    ];

    const result_targets = new Set(machines.flatMap(m => m.result_target?.type === "chest" ? [m.result_target.id] : []));
    // Keep the simulator's more exact refusal from `validateConfig` ("Machine <id> places its results into infinity chest / buffer chest <id>. The clock generator cannot clock that yet.").
    const unsourced = unsourcedContainers(containers, moves, named, spoilOf).filter(({ id, kind }) => {
        const chest = chest_by_id.get(id)!;
        return !(result_targets.has(id) && (chest.type === "infinity-chest" && kind === "nothing" || chest.type === "buffer-chest"));
    });
    if (unsourced.length === 0) return null;
    return unsourced.map(({ id, kind, reason, source_entity }) => {
        const chest = chest_by_id.get(id)!;
        if (chest.type === "rocket-silo" && kind === "nothing") {
            const silo_problem = removedCargoProblem(config.inserters, id);
            if (silo_problem !== null) return silo_problem;
        }
        const label = chest.type === "infinity-chest" ? `Infinity chest ${chest.id}` : chestName(chest.type, chest.id);
        const final_reason: ContainerSupplyReason | undefined = reason === "slots-reject" && chest.type === "buffer-chest"
            ? "item-reject"
            : reason
                ?? (chest.type === "infinity-chest" && kind === "sourced" ? "empty-infinity"
                    : chest.type === "rocket-silo" && kind === "sourced" ? "empty-silo" : undefined);
        const source_name = reason === "unsimulated-belt-item" && source_entity !== undefined ? `Belt ${source_entity}` : undefined;
        return containerSupplyMessage(label, kind, final_reason, source_name);
    }).join(" ");
}
