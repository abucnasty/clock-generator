/**
 * Graph, filter, and recipe-item helpers for `sharedSupplyForCut`.
 * Evaluates per-route item flow across inserter, loader and splitter filters without pooling across routes.
 */
import { pushTo } from "../common/group-by";
import { decodedItemRef, isActiveRequestSection, requestRowStanding } from "../config/chest-filters";
import { higherQualitiesOf, withSpoilResults } from "../config/container-supply";
import type { FactorioData } from "../data/factorio-data-types";
import { ITEM_QUALITIES, isItemQuality, isItemRef, ItemSet, itemRef, type ItemQuality, type ItemRef } from "../data/item-ref";
import { recipeWithItemQuality } from "../entities/machine/recipe/recipe-metadata";
import { own } from "./assemble-data";
import { endTypeOf, ofKind } from "./build-entity";
import { burnerFuelsOf } from "./burner-fuels";
import { filterLetsThrough, splitterLetsThrough, type BuildFlows, type InserterFilter } from "./flows-helpers";
import { RECEIVER_LOGISTIC_CHESTS, type PasteReach } from "./section-questions";
import type { BeltPiece, BuildWorld } from "./world";

export type FlowState = "certain" | "possible" | "none";
export type EdgeState = "certain" | "open" | "blocked";

export type MachineProducts = {
    /** Products always produced by the machine's recipe (including same-quality spoilage). */
    exact: ItemSet;
    /** Higher-quality products possible only via installed quality modules (including spoilage). */
    higher: ItemSet;
} | null;

export type SectionUses = {
    /** True when a kept machine taking from this supply has an open recipe, or a kept non-machine container takes from it. */
    open: boolean;
    /** Items the section takes along at least one certain (non-circuit-filtered) route. */
    exact: ItemSet;
    /** Items the section can take only through an open/circuit-filtered route. */
    possible: ItemSet;
};

export const combineFlow = (a: FlowState, b: FlowState): FlowState =>
    a === "none" || b === "none" ? "none" : a === "certain" && b === "certain" ? "certain" : "possible";

export const bestFlow = (a: FlowState, b: FlowState): FlowState =>
    a === "certain" || b === "certain" ? "certain" : a === "possible" || b === "possible" ? "possible" : "none";

export const sectionUseState = (uses: SectionUses, item: ItemRef): FlowState =>
    uses.exact.has(item) ? "certain" : (uses.possible.has(item) || uses.open) ? "possible" : "none";

export function buildSupplyContext({
    reach,
    removed,
    left_out_machines,
    world,
    flows,
    inserter_filters,
    data,
}: {
    reach: PasteReach;
    removed: ReadonlySet<number>;
    left_out_machines: ReadonlySet<number>;
    world: BuildWorld;
    flows: BuildFlows;
    inserter_filters: ReadonlyMap<number, InserterFilter>;
    data: FactorioData;
}) {
    // Reverse flow adjacency built once per cut: O(V + E).
    const flow_prev = new Map<number, number[]>();
    for (const [from, targets] of reach.flow_next) {
        for (const to of targets) pushTo(flow_prev, to, from);
    }

    const isBeltOrLoader = (n: number): boolean =>
        world.piece(n) !== undefined || world.entity(n)?.prototype === "loader-1x1";

    // Linked chests share inventory only within the same prototype and link_id (default 0 when omitted in blueprints).
    const linkGroupOf = (chest_number: number): string | null => {
        const entity = world.entity(chest_number);
        if (entity?.prototype !== "linked-container") return null;
        const id = ofKind(reach.reads.get(chest_number), "chest")?.link_id;
        const link_id = id === undefined ? 0 : (Number.isInteger(id) && id >= 0 ? id : null);
        return link_id === null ? null : `${entity.name}:${link_id}`;
    };

    // Uniform rule for unreadable/circuit-set filters: treat as "open" (may pass any item, marking route possible).
    const filterState = (entity_number: number, item: ItemRef | null): EdgeState => {
        const read = reach.reads.get(entity_number);
        if (read?.circuit_set?.filters?.wired) return "open";
        const filter = inserter_filters.get(entity_number);
        if (filter === undefined) return "certain";
        if (filter.causes.length > 0) return "open";
        if (item === null) return "certain";
        return filterLetsThrough(filter, item) ? "certain" : "blocked";
    };

    const splitterState = (cur_piece: BeltPiece | undefined, next_piece: BeltPiece | undefined, item: ItemRef | null): EdgeState => {
        if (cur_piece?.splitter === null || cur_piece === undefined || next_piece === undefined) return "certain";
        const read = reach.reads.get(cur_piece.entity_number);
        if (read?.circuit_set?.filter?.wired) return "open";
        const filter = ofKind(read, "splitter")?.filter;
        if (filter === undefined || (cur_piece.splitter.output_priority !== "left" && cur_piece.splitter.output_priority !== "right")) {
            return "certain";
        }
        if (ITEM_QUALITIES.indexOf(filter.quality as ItemQuality) < 0) return "open";
        if (item === null) return "certain";
        return splitterLetsThrough(cur_piece, read, next_piece, item) ? "certain" : "blocked";
    };

    // Two-state forward reachability for one item along `reach.flow_next` within `allowed`, preserving alternate routes.
    const routeFlowState = (
        starts: Iterable<number>,
        targets: ReadonlySet<number>,
        allowed: ReadonlySet<number>,
        item: ItemRef | null,
        allow_kept_intermediates: boolean,
    ): FlowState => {
        const best = new Map<number, "certain" | "possible">();
        const stack: number[] = [];
        for (const start of starts) {
            if (best.has(start)) continue;
            best.set(start, "certain");
            stack.push(start);
        }
        let found_possible = false;
        while (stack.length > 0) {
            const cur = stack.pop()!;
            const cur_state = best.get(cur)!;
            const cur_piece = world.piece(cur);
            for (const next of reach.flow_next.get(cur) ?? []) {
                if (!allowed.has(next)) continue;
                const s_state = splitterState(cur_piece, world.piece(next), item);
                if (s_state === "blocked") continue;
                const f_state = filterState(next, item);
                if (f_state === "blocked") continue;
                const next_state: "certain" | "possible" =
                    cur_state === "certain" && s_state === "certain" && f_state === "certain" ? "certain" : "possible";
                if (targets.has(next)) {
                    if (next_state === "certain") return "certain";
                    found_possible = true;
                    continue;
                }
                if (!allow_kept_intermediates && reach.kept_set.has(next)) continue;
                const next_entity = world.entity(next);
                if (next_entity?.kind === "machine") continue;
                if (next_entity?.kind === "chest" && !reach.isPassThroughChest(next)) continue;
                const prev = best.get(next);
                if (prev === "certain" || prev === next_state) continue;
                best.set(next, next_state);
                stack.push(next);
            }
        }
        return found_possible ? "possible" : "none";
    };

    // Backward walk along `flow_prev` restricted to `belt_nodes` for one item, returning how each node reaches `targets`.
    const backwardBeltStates = (
        targets: ReadonlySet<number>,
        belt_nodes: ReadonlySet<number>,
        item: ItemRef | null,
    ): Map<number, "certain" | "possible"> => {
        const best = new Map<number, "certain" | "possible">();
        const stack: number[] = [];
        for (const t of targets) {
            if (best.has(t)) continue;
            best.set(t, "certain");
            stack.push(t);
        }
        while (stack.length > 0) {
            const cur = stack.pop()!;
            const cur_state = best.get(cur)!;
            const cur_piece = world.piece(cur);
            const f_state = filterState(cur, item);
            if (f_state === "blocked") continue;
            for (const prev of flow_prev.get(cur) ?? []) {
                if (!belt_nodes.has(prev)) continue;
                const s_state = splitterState(world.piece(prev), cur_piece, item);
                if (s_state === "blocked") continue;
                const prev_state: "certain" | "possible" =
                    cur_state === "certain" && s_state === "certain" && f_state === "certain" ? "certain" : "possible";
                const existing = best.get(prev);
                if (existing === "certain" || existing === prev_state) continue;
                best.set(prev, prev_state);
                stack.push(prev);
            }
        }
        return best;
    };

    // Memoized forward walk from non-belt removed nodes (inserters, input loaders, pass-through chests) to left-out machines.
    const taker_memo = new Map<number, { machines: readonly number[]; nodes: readonly number[] }>();
    const downstreamRemoved = (start: number): { machines: readonly number[]; nodes: readonly number[] } => {
        const cached = taker_memo.get(start);
        if (cached !== undefined) return cached;
        const found = new Set<number>();
        const seen = new Set<number>([start]);
        const stack = [start];
        while (stack.length > 0) {
            const n = stack.pop()!;
            if (left_out_machines.has(n)) {
                found.add(n);
                continue;
            }
            const entity = world.entity(n);
            if (entity?.kind === "machine") continue;
            if (entity?.kind === "chest" && !reach.isPassThroughChest(n)) continue;
            for (const next of reach.flow_next.get(n) ?? []) {
                if (seen.has(next) || reach.kept_set.has(next)) continue;
                if (isBeltOrLoader(next)) continue;
                seen.add(next);
                stack.push(next);
            }
        }
        const result = { machines: [...found], nodes: [...seen] };
        taker_memo.set(start, result);
        return result;
    };

    const collectBeltPieceTakers = (piece: number, machines_out: Set<number>, nodes_out: Set<number>) => {
        for (const next of reach.flow_next.get(piece) ?? []) {
            if (reach.kept_set.has(next)) continue;
            const next_entity = world.entity(next);
            const is_input_loader = (next_entity?.prototype === "loader" || next_entity?.prototype === "loader-1x1")
                && (world.piece(next)?.end ?? endTypeOf(reach.reads.get(next)) ?? "input") !== "output";
            if (!is_input_loader && isBeltOrLoader(next)) continue;
            if (!is_input_loader && !removed.has(next)) continue;
            const down = downstreamRemoved(next);
            if (down.machines.length === 0) continue;
            for (const machine of down.machines) machines_out.add(machine);
            for (const node of down.nodes) nodes_out.add(node);
        }
    };

    // Forward walk from a linked-chest group through inserters, pass-through chests, output loaders, and belts to left-out machines.
    const forwardLinkedTakers = (chests: readonly number[]): { takers: Set<number>; visited: Set<number> } => {
        const takers = new Set<number>();
        const visited = new Set<number>(chests);
        const stack: number[] = [];
        for (const chest of chests) {
            for (const next of reach.flow_next.get(chest) ?? []) {
                if (visited.has(next) || reach.kept_set.has(next)) continue;
                visited.add(next);
                stack.push(next);
            }
        }
        while (stack.length > 0) {
            const n = stack.pop()!;
            if (left_out_machines.has(n)) {
                takers.add(n);
                continue;
            }
            const entity = world.entity(n);
            if (entity?.kind === "machine") continue;
            if (entity?.kind === "chest" && !reach.isPassThroughChest(n)) continue;
            for (const next of reach.flow_next.get(n) ?? []) {
                if (visited.has(next) || reach.kept_set.has(next)) continue;
                visited.add(next);
                stack.push(next);
            }
        }
        return { takers, visited };
    };

    // Backward walk along flow_prev from any set of starts, stopping at machines and non-buffer infinity chests.
    const backwardFeeders = (starts: Iterable<number>): {
        feeders: Set<number>;
        belt_pieces: Set<number>;
        receivers: Set<number>;
        linked_groups: Set<string>;
        visited: Set<number>;
    } => {
        const feeders = new Set<number>();
        const belt_pieces = new Set<number>();
        const receivers = new Set<number>();
        const linked_groups = new Set<string>();
        const visited = new Set<number>();
        const stack: number[] = [];
        for (const start of starts) {
            if (visited.has(start)) continue;
            visited.add(start);
            stack.push(start);
        }
        while (stack.length > 0) {
            const n = stack.pop()!;
            if (left_out_machines.has(n)) {
                feeders.add(n);
                continue;
            }
            const entity = world.entity(n);
            if (entity?.kind === "machine") continue;
            if (world.piece(n) !== undefined) belt_pieces.add(n);
            if (entity?.kind === "chest") {
                if (entity.prototype === "linked-container") {
                    const group = linkGroupOf(n);
                    if (group !== null) linked_groups.add(group);
                } else if (entity.prototype === "logistic-container" && RECEIVER_LOGISTIC_CHESTS.has(entity.name)) {
                    receivers.add(n);
                }
                if (!reach.isPassThroughChest(n)) continue;
            }
            for (const prev of flow_prev.get(n) ?? []) {
                if (visited.has(prev)) continue;
                visited.add(prev);
                stack.push(prev);
            }
        }
        return { feeders, belt_pieces, receivers, linked_groups, visited };
    };

    const spoilOf = (name: string): string | undefined => own(data.item_prototype, name)?.spoil_result;
    const wired_recipes = new Set(flows.circuit_set.filter(c => c.sets === "recipe" && c.wired).map(c => c.entity_number));
    const furnace_flows = new Map(flows.machines.map(m => [m.entity_number, m] as const));
    const burner_fuels_cache = new Map<string, readonly ItemRef[]>();
    const burnerFuelsAllQualities = (prototype_name: string): readonly ItemRef[] => {
        const cached = burner_fuels_cache.get(prototype_name);
        if (cached !== undefined) return cached;
        const all = burnerFuelsOf(data, prototype_name).flatMap(fuel => [fuel, ...higherQualitiesOf(fuel)]);
        burner_fuels_cache.set(prototype_name, all);
        return all;
    };

    const resolveMachineRecipe = (machine: number) => {
        if (wired_recipes.has(machine)) return "open" as const;
        const entity = world.entity(machine);
        const machine_read = ofKind(reach.reads.get(machine), "machine");
        const furnace_flow = furnace_flows.get(machine);
        const recipe_name = machine_read?.recipe ?? furnace_flow?.recipe ?? undefined;
        if (recipe_name === undefined) {
            const is_furnace = entity !== undefined && own(data.crafting_machine, entity.name)?.type === "furnace";
            return is_furnace ? ("open" as const) : ("none" as const);
        }
        const recipe = own(data.recipe, recipe_name);
        if (recipe === undefined) return "open" as const;
        const raw_quality = furnace_flow?.quality ?? machine_read?.recipe_quality;
        if (raw_quality !== undefined && !isItemQuality(raw_quality)) return "open" as const;
        const quality: ItemQuality = raw_quality !== undefined && recipe.allow_quality !== false ? raw_quality : "normal";
        try {
            return { entity, machine_read, recipe, quality, qualified: recipeWithItemQuality(recipe, quality) };
        } catch {
            return "open" as const;
        }
    };

    const products_cache = new Map<number, MachineProducts>();
    const machineProducts = (machine: number): MachineProducts => {
        const cached = products_cache.get(machine);
        if (cached !== undefined) return cached;
        const resolved = resolveMachineRecipe(machine);
        if (resolved === "open") {
            products_cache.set(machine, null);
            return null;
        }
        if (resolved === "none") {
            const empty: MachineProducts = { exact: new ItemSet(), higher: new ItemSet() };
            products_cache.set(machine, empty);
            return empty;
        }
        const { entity, machine_read, recipe, quality, qualified } = resolved;
        const base_items = qualified.results
            .filter(entry => entry.type !== "fluid")
            .map(entry => isItemRef(entry.name) ? entry.name : itemRef(entry.name, quality));
        const exact = new ItemSet(withSpoilResults(base_items, spoilOf));
        const machine_meta = entity === undefined ? undefined : own(data.crafting_machine, entity.name);
        const allows_quality = recipe.allow_quality !== false
            && [machine_meta?.allowed_effects ?? []].flat().includes("quality");
        const has_quality_modules = allows_quality
            && (machine_read?.requests.some(req => own(data.module, req.item)?.category === "quality") ?? false);
        const higher = has_quality_modules
            ? new ItemSet(withSpoilResults(base_items.flatMap(higherQualitiesOf), spoilOf))
            : new ItemSet();
        const result: MachineProducts = { exact, higher };
        products_cache.set(machine, result);
        return result;
    };

    const ingredients_cache = new Map<number, ItemSet | null>();
    const machineIngredients = (machine: number): ItemSet | null => {
        const cached = ingredients_cache.get(machine);
        if (cached !== undefined) return cached;
        const resolved = resolveMachineRecipe(machine);
        if (resolved === "open") {
            ingredients_cache.set(machine, null);
            return null;
        }
        const items = new ItemSet();
        if (resolved !== "none") {
            for (const entry of resolved.qualified.ingredients) {
                if (entry.type === "fluid") continue;
                items.add(isItemRef(entry.name) ? entry.name : itemRef(entry.name, resolved.quality));
            }
        }
        const entity = world.entity(machine);
        if (entity !== undefined) {
            for (const fuel of burnerFuelsAllQualities(entity.name)) items.add(fuel);
        }
        ingredients_cache.set(machine, items);
        return items;
    };

    // Items the chosen section can pull from `starts` (belt pieces or a kept supply chest) into its kept machines.
    const sectionUsesFrom = (starts: readonly number[]): SectionUses => {
        const kept_machines = new Set<number>();
        const forward_nodes = new Set<number>(starts);
        const stack: number[] = [];
        for (const start of starts) {
            for (const next of reach.flow_next.get(start) ?? []) {
                const next_entity = world.entity(next);
                const is_input_loader = (next_entity?.prototype === "loader" || next_entity?.prototype === "loader-1x1")
                    && (world.piece(next)?.end ?? endTypeOf(reach.reads.get(next)) ?? "input") !== "output";
                if (!reach.kept_set.has(next) && !is_input_loader) continue;
                if (forward_nodes.has(next)) continue;
                forward_nodes.add(next);
                stack.push(next);
            }
        }
        while (stack.length > 0) {
            const n = stack.pop()!;
            const entity = world.entity(n);
            if (entity?.kind === "machine" && reach.kept_set.has(n)) {
                kept_machines.add(n);
                continue;
            }
            if (entity?.kind === "machine") continue;
            if (entity?.kind === "chest" && !reach.isPassThroughChest(n)) continue;
            for (const next of reach.flow_next.get(n) ?? []) {
                if (forward_nodes.has(next) || !reach.kept_set.has(next)) continue;
                if (isBeltOrLoader(next)) continue;
                forward_nodes.add(next);
                stack.push(next);
            }
        }
        if (kept_machines.size === 0) return { open: true, exact: new ItemSet(), possible: new ItemSet() };
        const exact = new ItemSet();
        const possible = new ItemSet();
        let open = false;
        for (const km of kept_machines) {
            const ing = machineIngredients(km);
            if (ing === null) {
                open = true;
                continue;
            }
            const target = new Set<number>([km]);
            for (const item of ing) {
                const state = routeFlowState(starts, target, forward_nodes, item, true);
                if (state === "certain") exact.add(item);
                else if (state === "possible") possible.add(item);
            }
        }
        return { open, exact, possible };
    };

    const item_names = new Set(Object.keys(data.item));
    const receiver_items_cache = new Map<number, ItemSet | null>();
    const receiverRequestedItems = (chest_number: number): ItemSet | null => {
        const cached = receiver_items_cache.get(chest_number);
        if (cached !== undefined) return cached;
        const entity = world.entity(chest_number);
        const read = ofKind(reach.reads.get(chest_number), "chest");
        if (entity === undefined || read === undefined || entity.name === "storage-chest" || read.circuit_set?.requests?.wired) {
            receiver_items_cache.set(chest_number, null);
            return null;
        }
        const items = new ItemSet();
        for (const section of read.request_filters?.sections ?? []) {
            if (!isActiveRequestSection(section)) continue;
            for (const row of section.filters) {
                if ((row.count ?? 0) <= 0) continue;
                const standing = requestRowStanding(row, section, item_names);
                if (standing.kind === "ignored") continue;
                if (standing.kind === "counts") {
                    items.add(standing.item);
                    continue;
                }
                if (standing.reason === "quality") {
                    const decoded = decodedItemRef(standing.item, standing.quality);
                    if (decoded !== undefined) {
                        items.add(decoded);
                        continue;
                    }
                }
                receiver_items_cache.set(chest_number, null);
                return null;
            }
        }
        // Preserve an empty ItemSet separately from null (unknown): an ordinary requester with no active requests matches nothing.
        receiver_items_cache.set(chest_number, items);
        return items;
    };

    return {
        linkGroupOf,
        filterState,
        routeFlowState,
        backwardBeltStates,
        collectBeltPieceTakers,
        forwardLinkedTakers,
        backwardFeeders,
        machineProducts,
        machineIngredients,
        sectionUsesFrom,
        receiverRequestedItems,
    };
}
