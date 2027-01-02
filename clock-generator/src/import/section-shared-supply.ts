/**
 * Finds the supply belts and supply chests of the chosen section that left-out machines touch (take from, feed, or reach
 * through logistic or linked chests). Reuses `PasteReach` built once per cut in `section-questions.ts`.
 */
import { pushTo } from "../common/group-by";
import { decodedItemRef, isActiveRequestSection, requestRowStanding } from "../config/chest-filters";
import { higherQualitiesOf, withSpoilResults } from "../config/container-supply";
import type { FactorioData } from "../data/factorio-data-types";
import { isItemQuality, isItemRef, ItemSet, itemRef, type ItemQuality } from "../data/item-ref";
import { recipeWithItemQuality } from "../entities/machine/recipe/recipe-metadata";
import { byNumber, own } from "./assemble-data";
import { endTypeOf, ofKind } from "./build-entity";
import type { BuildFlows } from "./flows-helpers";
import type { BuildGeometry } from "./geometry-paths";
import type { ImportBuild, SharedSupply } from "./outcome";
import { PROVIDER_LOGISTIC_CHESTS, RECEIVER_LOGISTIC_CHESTS, type PasteReach } from "./section-questions";
import type { BuildWorld } from "./world";

type MachineProducts = {
    /** Products always produced by the machine's recipe (including same-quality spoilage). */
    exact: ItemSet;
    /** Higher-quality products possible only via installed quality modules (including spoilage). */
    higher: ItemSet;
} | null;

export function sharedSupplyForCut({
    reach,
    removed,
    whole,
    world,
    geometry,
    flows,
    data,
}: {
    reach: PasteReach;
    removed: ReadonlySet<number>;
    whole: ImportBuild;
    world: BuildWorld;
    geometry: BuildGeometry;
    flows: BuildFlows;
    data: FactorioData;
}): SharedSupply[] {
    if (reach.kept_input_lines.size === 0 && reach.kept_supply_chests.size === 0) return [];
    const left_out_machines = new Set<number>();
    for (const entity of world.entities) {
        if (entity.kind === "machine" && removed.has(entity.entity_number)) left_out_machines.add(entity.entity_number);
    }
    if (left_out_machines.size === 0) return [];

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

    // Memoized forward walk from non-belt removed nodes (inserters, input loaders, pass-through chests) to left-out machines.
    const taker_memo = new Map<number, readonly number[]>();
    const downstreamRemovedMachines = (start: number): readonly number[] => {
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
        const list = [...found];
        taker_memo.set(start, list);
        return list;
    };

    const takersOffBeltPiece = (piece: number, out: Set<number>) => {
        for (const next of reach.flow_next.get(piece) ?? []) {
            if (reach.kept_set.has(next)) continue;
            const next_entity = world.entity(next);
            const is_input_loader = (next_entity?.prototype === "loader" || next_entity?.prototype === "loader-1x1")
                && (world.piece(next)?.end ?? endTypeOf(reach.reads.get(next)) ?? "input") !== "output";
            if (!is_input_loader && isBeltOrLoader(next)) continue;
            if (!is_input_loader && !removed.has(next)) continue;
            for (const machine of downstreamRemovedMachines(next)) out.add(machine);
        }
    };

    // Forward walk from a linked-chest group through inserters, pass-through chests, output loaders, and belts to left-out machines.
    const forwardLinkedTakers = (chests: readonly number[]): Set<number> => {
        const takers = new Set<number>();
        const seen = new Set<number>(chests);
        const stack: number[] = [];
        for (const chest of chests) {
            for (const next of reach.flow_next.get(chest) ?? []) {
                if (seen.has(next) || reach.kept_set.has(next)) continue;
                seen.add(next);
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
                if (seen.has(next) || reach.kept_set.has(next)) continue;
                seen.add(next);
                stack.push(next);
            }
        }
        return takers;
    };

    // Backward walk along flow_prev from any set of starts, stopping at machines and non-buffer infinity chests.
    const backwardFeeders = (starts: Iterable<number>): {
        feeders: Set<number>;
        belt_pieces: Set<number>;
        receivers: Set<number>;
        linked_groups: Set<string>;
    } => {
        const feeders = new Set<number>();
        const belt_pieces = new Set<number>();
        const receivers = new Set<number>();
        const linked_groups = new Set<string>();
        const seen = new Set<number>();
        const stack: number[] = [];
        for (const start of starts) {
            if (seen.has(start)) continue;
            seen.add(start);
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
                if (seen.has(prev)) continue;
                seen.add(prev);
                stack.push(prev);
            }
        }
        return { feeders, belt_pieces, receivers, linked_groups };
    };

    // Precompute logistic-provider feeders and per-group linked-chest feeders/takers once per cut.
    const provider_chests: number[] = [];
    const linked_by_group = new Map<string, number[]>();
    for (const entity of world.entities) {
        if (entity.prototype === "logistic-container" && PROVIDER_LOGISTIC_CHESTS.has(entity.name) && !reach.kept_set.has(entity.entity_number)) {
            provider_chests.push(entity.entity_number);
        } else if (entity.prototype === "linked-container") {
            const group = linkGroupOf(entity.entity_number);
            if (group !== null) pushTo(linked_by_group, group, entity.entity_number);
        }
    }
    const provider_feeders = provider_chests.length === 0 ? new Set<number>() : backwardFeeders(provider_chests).feeders;
    const linked_feeders_by_group = new Map<string, Set<number>>();
    const linked_takers_by_group = new Map<string, Set<number>>();
    for (const [group, chests] of linked_by_group) {
        linked_feeders_by_group.set(group, backwardFeeders(chests).feeders);
        linked_takers_by_group.set(group, forwardLinkedTakers(chests));
    }

    const spoilOf = (name: string): string | undefined => own(data.item_prototype, name)?.spoil_result;
    const wired_recipes = new Set(flows.circuit_set.filter(c => c.sets === "recipe" && c.wired).map(c => c.entity_number));
    const furnace_flows = new Map(flows.machines.map(m => [m.entity_number, m] as const));
    const products_cache = new Map<number, MachineProducts>();
    const machineProducts = (machine: number): MachineProducts => {
        const cached = products_cache.get(machine);
        if (cached !== undefined) return cached;
        if (wired_recipes.has(machine)) {
            products_cache.set(machine, null);
            return null;
        }
        const entity = world.entity(machine);
        const machine_read = ofKind(reach.reads.get(machine), "machine");
        const furnace_flow = furnace_flows.get(machine);
        const recipe_name = machine_read?.recipe ?? furnace_flow?.recipe ?? undefined;
        if (recipe_name === undefined) {
            const is_furnace = entity !== undefined && own(data.crafting_machine, entity.name)?.type === "furnace";
            const result: MachineProducts = is_furnace ? null : { exact: new ItemSet(), higher: new ItemSet() };
            products_cache.set(machine, result);
            return result;
        }
        const recipe = own(data.recipe, recipe_name);
        if (recipe === undefined) {
            products_cache.set(machine, null);
            return null;
        }
        const raw_quality = furnace_flow?.quality ?? machine_read?.recipe_quality;
        if (raw_quality !== undefined && !isItemQuality(raw_quality)) {
            products_cache.set(machine, null);
            return null;
        }
        const quality: ItemQuality = raw_quality !== undefined && recipe.allow_quality !== false ? raw_quality : "normal";
        let qualified_results: readonly { type?: string; name: string | ReturnType<typeof itemRef> }[];
        try {
            qualified_results = recipeWithItemQuality(recipe, quality).results;
        } catch {
            products_cache.set(machine, null);
            return null;
        }
        const base_items = qualified_results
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

    const isUncertainMachine = (machine: number): boolean => machineProducts(machine) === null;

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

    const matchingLogisticFeeders = (receiver: number): { machines: number[]; possible: boolean } => {
        if (provider_feeders.size === 0) return { machines: [], possible: false };
        const wanted = receiverRequestedItems(receiver);
        if (wanted !== null && wanted.size === 0) return { machines: [], possible: false };
        const matched: number[] = [];
        let possible = false;
        for (const machine of provider_feeders) {
            const produces = machineProducts(machine);
            if (produces !== null && produces.exact.size === 0 && produces.higher.size === 0) continue;
            if (wanted === null || produces === null) {
                matched.push(machine);
                possible = true;
            } else if ([...produces.exact].some(item => wanted.has(item))) {
                matched.push(machine);
            } else if ([...produces.higher].some(item => wanted.has(item))) {
                matched.push(machine);
                possible = true;
            }
        }
        return { machines: matched, possible };
    };

    const pieces_of_line = new Map<number, readonly number[]>(geometry.lines.map(line => [line.first, line.pieces]));
    const place_of_line = new Map<number, number>(whole.layout.lines.map(line => [line.first, line.place]));
    const belt_entries: Extract<SharedSupply, { kind: "belt" }>[] = [];

    for (const line of [...reach.kept_input_lines].sort(byNumber)) {
        const place = place_of_line.get(line);
        const line_pieces = pieces_of_line.get(line);
        if (place === undefined || line_pieces === undefined) continue;
        const line_piece_set = new Set<number>(line_pieces);
        const { feeders, belt_pieces, receivers, linked_groups } = backwardFeeders(line_pieces);
        const direct_takers = new Set<number>();
        const upstream_takers = new Set<number>();

        // Include downstream belt branches of any upstream splitter feeding this belt.
        const taker_pieces = new Set<number>(belt_pieces);
        const splitter_stack: number[] = [];
        for (const piece of belt_pieces) {
            if (world.piece(piece)?.kind === "splitter") splitter_stack.push(piece);
        }
        while (splitter_stack.length > 0) {
            const cur = splitter_stack.pop()!;
            for (const next of reach.belt_next.get(cur) ?? []) {
                if (taker_pieces.has(next) || reach.kept_set.has(next)) continue;
                taker_pieces.add(next);
                splitter_stack.push(next);
            }
        }
        for (const piece of taker_pieces) {
            takersOffBeltPiece(piece, line_piece_set.has(piece) ? direct_takers : upstream_takers);
        }

        let possible = false;
        for (const receiver of receivers) {
            const match = matchingLogisticFeeders(receiver);
            for (const machine of match.machines) feeders.add(machine);
            if (match.possible) possible = true;
        }
        for (const group of linked_groups) {
            for (const machine of linked_feeders_by_group.get(group) ?? []) feeders.add(machine);
            for (const machine of linked_takers_by_group.get(group) ?? []) upstream_takers.add(machine);
        }

        if (feeders.size === 0 && direct_takers.size === 0 && upstream_takers.size === 0) continue;
        const machines = [...new Set([...feeders, ...direct_takers, ...upstream_takers])].sort(byNumber);
        if (machines.some(isUncertainMachine)) possible = true;
        const has_feeders = feeders.size > 0;
        const has_direct = direct_takers.size > 0;
        const has_upstream = upstream_takers.size > 0;
        const way: Extract<SharedSupply, { kind: "belt" }>["way"] =
            has_feeders && (has_direct || has_upstream) ? "both"
                : has_feeders ? "feeds"
                    : has_direct && has_upstream ? "both"
                        : has_upstream ? "upstream"
                            : "takes";
        belt_entries.push({ kind: "belt", line, place, way, machines, ...(possible && { possible: true as const }) });
    }
    belt_entries.sort((a, b) => a.place - b.place || a.line - b.line);

    const chest_entries: Extract<SharedSupply, { kind: "chest" }>[] = [];
    for (const chest of [...reach.kept_supply_chests].sort(byNumber)) {
        const entity = world.entity(chest);
        if (entity === undefined) continue;
        if (entity.prototype === "linked-container") {
            const group = linkGroupOf(chest);
            if (group === null) continue;
            const machines = [...new Set([
                ...(linked_feeders_by_group.get(group) ?? []),
                ...(linked_takers_by_group.get(group) ?? []),
            ])].sort(byNumber);
            if (machines.length > 0) {
                const possible = machines.some(isUncertainMachine);
                chest_entries.push({
                    kind: "chest",
                    entity_number: chest,
                    way: "linked",
                    machines,
                    ...(possible && { possible: true as const }),
                });
            }
        } else if (entity.prototype === "logistic-container") {
            const match = matchingLogisticFeeders(chest);
            const machines = match.machines.sort(byNumber);
            if (machines.length > 0) {
                chest_entries.push({
                    kind: "chest",
                    entity_number: chest,
                    way: "logistic",
                    machines,
                    ...(match.possible && { possible: true as const }),
                });
            }
        }
    }

    return [...belt_entries, ...chest_entries];
}
