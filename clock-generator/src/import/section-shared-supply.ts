/**
 * Finds the supply belts and supply chests of the chosen section that left-out machines touch (take from, feed, or reach
 * through logistic or linked chests). Reuses `PasteReach` built once per cut in `section-questions.ts`.
 */
import { pushTo } from "../common/group-by";
import type { FactorioData } from "../data/factorio-data-types";
import { ItemMap, ItemSet, type ItemRef } from "../data/item-ref";
import { byNumber } from "./assemble-data";
import type { BuildFlows, InserterFilter } from "./flows-helpers";
import type { BuildGeometry } from "./geometry-paths";
import type { ImportBuild, SharedSupply } from "./outcome";
import { PROVIDER_LOGISTIC_CHESTS, type PasteReach } from "./section-questions";
import {
    bestFlow,
    buildSupplyContext,
    combineFlow,
    sectionUseState,
    type FlowState,
    type SectionUses,
} from "./section-shared-supply-routes";
import type { BuildWorld } from "./world";

export function sharedSupplyForCut({
    reach,
    removed,
    whole,
    world,
    geometry,
    flows,
    inserter_filters,
    data,
}: {
    reach: PasteReach;
    removed: ReadonlySet<number>;
    whole: ImportBuild;
    world: BuildWorld;
    geometry: BuildGeometry;
    flows: BuildFlows;
    inserter_filters: ReadonlyMap<number, InserterFilter>;
    data: FactorioData;
}): SharedSupply[] {
    if (reach.kept_input_lines.size === 0 && reach.kept_supply_chests.size === 0) return [];
    const left_out_machines = new Set<number>();
    for (const entity of world.entities) {
        if (entity.kind === "machine" && removed.has(entity.entity_number)) left_out_machines.add(entity.entity_number);
    }
    if (left_out_machines.size === 0) return [];

    const ctx = buildSupplyContext({ reach, removed, left_out_machines, world, flows, inserter_filters, data });
    const {
        linkGroupOf, filterState, routeFlowState, backwardBeltStates, collectBeltPieceTakers,
        forwardLinkedTakers, backwardFeeders, machineProducts, machineIngredients, sectionUsesFrom, receiverRequestedItems,
    } = ctx;

    // Precompute logistic-provider feeders + upstream subgraph and per-group linked-chest info once per cut.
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
    const provider_chest_set = new Set<number>(provider_chests);
    const provider_back = provider_chests.length === 0 ? null : backwardFeeders(provider_chests);
    const provider_feeders = provider_back?.feeders ?? new Set<number>();
    const provider_upstream = provider_back?.visited ?? new Set<number>();

    const reaches_provider_memo = new Map<number, ItemMap<FlowState>>();
    const itemReachesProvider = (machine: number, item: ItemRef): FlowState => {
        let map = reaches_provider_memo.get(machine);
        if (map === undefined) {
            map = new ItemMap<FlowState>();
            reaches_provider_memo.set(machine, map);
        }
        const cached = map.get(item);
        if (cached !== undefined) return cached;
        const state = routeFlowState([machine], provider_chest_set, provider_upstream, item, false);
        map.set(item, state);
        return state;
    };

    const linked_group_info = new Map<string, {
        chests: Set<number>;
        raw_feeders: Set<number>;
        back_visited: Set<number>;
        raw_takers: Set<number>;
        fwd_visited: Set<number>;
    }>();
    for (const [group, chests] of linked_by_group) {
        const back = backwardFeeders(chests);
        const fwd = forwardLinkedTakers(chests);
        linked_group_info.set(group, {
            chests: new Set(chests),
            raw_feeders: back.feeders,
            back_visited: back.visited,
            raw_takers: fwd.takers,
            fwd_visited: fwd.visited,
        });
    }

    // Match left-out logistic provider feeders against a receiver chest, verifying per-route filters on both sides.
    const matchingLogisticFeeders = (
        receiver: number,
        receiverOutState: (item: ItemRef | null) => FlowState,
    ): { machines: number[]; possible: boolean } => {
        if (provider_feeders.size === 0) return { machines: [], possible: false };
        const wanted = receiverRequestedItems(receiver);
        if (wanted !== null && wanted.size === 0) return { machines: [], possible: false };
        const matched: number[] = [];
        let possible = false;
        for (const machine of provider_feeders) {
            const produces = machineProducts(machine);
            let best: FlowState = "none";
            if (produces === null) {
                if (wanted === null) {
                    if (combineFlow(routeFlowState([machine], provider_chest_set, provider_upstream, null, false), receiverOutState(null)) !== "none") {
                        best = "possible";
                    }
                } else {
                    for (const item of wanted) {
                        if (combineFlow(itemReachesProvider(machine, item), receiverOutState(item)) !== "none") {
                            best = "possible";
                            break;
                        }
                    }
                }
            } else if (produces.exact.size > 0 || produces.higher.size > 0) {
                if (wanted === null) {
                    for (const item of [...produces.exact, ...produces.higher]) {
                        if (combineFlow(itemReachesProvider(machine, item), receiverOutState(item)) !== "none") {
                            best = "possible";
                            break;
                        }
                    }
                } else {
                    for (const item of produces.exact) {
                        if (!wanted.has(item)) continue;
                        best = bestFlow(best, combineFlow(itemReachesProvider(machine, item), receiverOutState(item)));
                        if (best === "certain") break;
                    }
                    if (best === "none") {
                        for (const item of produces.higher) {
                            if (!wanted.has(item)) continue;
                            if (combineFlow(itemReachesProvider(machine, item), receiverOutState(item)) !== "none") {
                                best = "possible";
                                break;
                            }
                        }
                    }
                }
            }
            if (best !== "none") {
                matched.push(machine);
                if (best === "possible") possible = true;
            }
        }
        return { machines: matched, possible };
    };

    // Match left-out feeders into `targets` against `section_uses` (and optional post-target `tailState`).
    const matchFeeders = (
        raw_feeders: ReadonlySet<number>,
        targets: ReadonlySet<number>,
        allowed: ReadonlySet<number>,
        uses: SectionUses,
        tailState: (item: ItemRef | null) => FlowState = () => "certain",
    ): { machines: Set<number>; possible: boolean } => {
        const machines = new Set<number>();
        let possible = false;
        const known_uses = new ItemSet([...uses.exact, ...uses.possible]);
        for (const machine of raw_feeders) {
            const produces = machineProducts(machine);
            let best: FlowState = "none";
            if (produces === null) {
                if (uses.open) {
                    if (combineFlow(routeFlowState([machine], targets, allowed, null, false), tailState(null)) !== "none") {
                        best = "possible";
                    }
                } else {
                    for (const item of known_uses) {
                        if (combineFlow(routeFlowState([machine], targets, allowed, item, false), tailState(item)) !== "none") {
                            best = "possible";
                            break;
                        }
                    }
                }
            } else if (produces.exact.size > 0 || produces.higher.size > 0) {
                for (const item of produces.exact) {
                    const use_st = sectionUseState(uses, item);
                    if (use_st === "none") continue;
                    best = bestFlow(best, combineFlow(combineFlow(routeFlowState([machine], targets, allowed, item, false), tailState(item)), use_st));
                    if (best === "certain") break;
                }
                if (best === "none") {
                    for (const item of produces.higher) {
                        if (sectionUseState(uses, item) === "none") continue;
                        if (combineFlow(routeFlowState([machine], targets, allowed, item, false), tailState(item)) !== "none") {
                            best = "possible";
                            break;
                        }
                    }
                }
            }
            if (best !== "none") {
                machines.add(machine);
                if (best === "possible") possible = true;
            }
        }
        return { machines, possible };
    };

    // Match left-out takers taking from `starts` (belt pieces or linked chests) against items used by the section.
    const matchTakers = (
        raw_takers: ReadonlySet<number>,
        allowed: ReadonlySet<number>,
        uses: SectionUses,
        settled_items: ItemSet | null,
        startsForItem: (item: ItemRef | null) => { certain: number[]; possible: number[] },
    ): { machines: Set<number>; possible: boolean } => {
        const machines = new Set<number>();
        let possible = false;
        const known_uses = new ItemSet([...uses.exact, ...uses.possible]);
        const shared_known = settled_items === null
            ? known_uses
            : uses.open
                ? settled_items
                : new ItemSet([...known_uses].filter(item => settled_items.has(item)));
        const routeFromStarts = (starts: { certain: number[]; possible: number[] }, target: ReadonlySet<number>, item: ItemRef | null): FlowState => {
            let best: FlowState = "none";
            if (starts.certain.length > 0) {
                best = routeFlowState(starts.certain, target, allowed, item, false);
                if (best === "certain") return "certain";
            }
            if (starts.possible.length > 0 && routeFlowState(starts.possible, target, allowed, item, false) !== "none") {
                best = "possible";
            }
            return best;
        };

        for (const machine of raw_takers) {
            const target = new Set<number>([machine]);
            const taker_needs = machineIngredients(machine);
            let best: FlowState = "none";
            if (taker_needs === null) {
                if (uses.open && settled_items === null) {
                    if (routeFromStarts(startsForItem(null), target, null) !== "none") best = "possible";
                } else {
                    for (const item of shared_known) {
                        if (routeFromStarts(startsForItem(item), target, item) !== "none") {
                            best = "possible";
                            break;
                        }
                    }
                }
            } else if (taker_needs.size > 0) {
                const candidates = uses.open && settled_items === null
                    ? taker_needs
                    : new ItemSet([...taker_needs].filter(item => shared_known.has(item)));
                for (const item of candidates) {
                    const use_st = uses.open ? "certain" : sectionUseState(uses, item);
                    if (use_st === "none") continue;
                    best = bestFlow(best, combineFlow(routeFromStarts(startsForItem(item), target, item), use_st));
                    if (best === "certain") break;
                }
            }
            if (best !== "none") {
                machines.add(machine);
                if (best === "possible") possible = true;
            }
        }
        return { machines, possible };
    };

    const pieces_of_line = new Map<number, readonly number[]>(geometry.lines.map(line => [line.first, line.pieces]));
    const place_of_line = new Map<number, number>(whole.layout.lines.map(line => [line.first, line.place]));
    const belt_entries: Extract<SharedSupply, { kind: "belt" }>[] = [];

    for (const line of [...reach.kept_input_lines].sort(byNumber)) {
        const place = place_of_line.get(line);
        const line_pieces = pieces_of_line.get(line);
        if (place === undefined || line_pieces === undefined) continue;
        const line_piece_set = new Set<number>(line_pieces);
        const uses = sectionUsesFrom(line_pieces);
        const line_flows = flows.lanes.filter(l => l.line === line);
        const all_lanes_settled = line_flows.length === 2
            && line_flows.every(l => !l.waiting && !l.unread_drop && !l.unsettled)
            && !flows.questions.some(q => q.type === "lane-item" && q.subject.entity_number === line);
        const settled_belt_items = all_lanes_settled ? new ItemSet(line_flows.flatMap(l => l.items)) : null;

        const { feeders: raw_feeders, belt_pieces, receivers, linked_groups, visited } = backwardFeeders(line_pieces);
        const matched_feeders = matchFeeders(raw_feeders, line_piece_set, visited, uses);
        const feeders = matched_feeders.machines;
        let possible = matched_feeders.possible;

        // Direct takers off `line_pieces`
        const raw_direct_takers = new Set<number>();
        const direct_nodes = new Set<number>(line_pieces);
        for (const piece of line_pieces) collectBeltPieceTakers(piece, raw_direct_takers, direct_nodes);
        const line_starts = { certain: [...line_pieces], possible: [] as number[] };
        const matched_direct = matchTakers(raw_direct_takers, direct_nodes, uses, settled_belt_items, () => line_starts);
        const direct_takers = matched_direct.machines;
        if (matched_direct.possible) possible = true;

        // Upstream and sibling splitter-branch takers
        const upstream_pieces = new Set<number>([...belt_pieces].filter(p => !line_piece_set.has(p)));
        const branch_pieces = new Set<number>(belt_pieces);
        const splitter_stack: number[] = [];
        for (const piece of belt_pieces) {
            if (world.piece(piece)?.kind === "splitter") splitter_stack.push(piece);
        }
        while (splitter_stack.length > 0) {
            const cur = splitter_stack.pop()!;
            for (const next of reach.belt_next.get(cur) ?? []) {
                if (branch_pieces.has(next) || reach.kept_set.has(next)) continue;
                branch_pieces.add(next);
                splitter_stack.push(next);
            }
        }
        const raw_upstream_takers = new Set<number>();
        const upstream_allowed = new Set<number>([...branch_pieces].filter(p => !line_piece_set.has(p)));
        for (const piece of branch_pieces) {
            if (!line_piece_set.has(piece)) collectBeltPieceTakers(piece, raw_upstream_takers, upstream_allowed);
        }
        const back_belt_memo = new ItemMap<{ certain: number[]; possible: number[] }>();
        let back_belt_any: { certain: number[]; possible: number[] } | undefined;
        const upstreamStartsFor = (item: ItemRef | null): { certain: number[]; possible: number[] } => {
            const cached = item === null ? back_belt_any : back_belt_memo.get(item);
            if (cached !== undefined) return cached;
            const states = backwardBeltStates(line_piece_set, belt_pieces, item);
            const certain: number[] = [];
            const possible_starts: number[] = [];
            for (const piece of upstream_pieces) {
                const st = states.get(piece);
                if (st === "certain") certain.push(piece);
                else if (st === "possible") possible_starts.push(piece);
            }
            const res = { certain, possible: possible_starts };
            if (item === null) back_belt_any = res;
            else back_belt_memo.set(item, res);
            return res;
        };
        const matched_upstream = matchTakers(raw_upstream_takers, upstream_allowed, uses, settled_belt_items, upstreamStartsFor);
        const upstream_takers = matched_upstream.machines;
        if (matched_upstream.possible) possible = true;

        // Logistic requesters upstream of this belt
        for (const receiver of receivers) {
            const match = matchingLogisticFeeders(receiver, item => {
                const use_st = item === null ? "certain" : sectionUseState(uses, item);
                if (use_st === "none") return "none";
                return combineFlow(routeFlowState([receiver], line_piece_set, visited, item, false), use_st);
            });
            for (const machine of match.machines) feeders.add(machine);
            if (match.possible) possible = true;
        }

        // Linked chests upstream of this belt
        for (const group of linked_groups) {
            const info = linked_group_info.get(group);
            if (info === undefined) continue;
            const tailToLine = (item: ItemRef | null): FlowState => routeFlowState(info.chests, line_piece_set, visited, item, false);
            const lg_feeders = matchFeeders(info.raw_feeders, info.chests, info.back_visited, uses, tailToLine);
            for (const machine of lg_feeders.machines) feeders.add(machine);
            if (lg_feeders.possible) possible = true;
            const chest_list = [...info.chests];
            const lg_takers = matchTakers(info.raw_takers, info.fwd_visited, uses, settled_belt_items, item => {
                const st = tailToLine(item);
                return st === "certain" ? { certain: chest_list, possible: [] }
                    : st === "possible" ? { certain: [], possible: chest_list }
                        : { certain: [], possible: [] };
            });
            for (const machine of lg_takers.machines) upstream_takers.add(machine);
            if (lg_takers.possible) possible = true;
        }

        if (feeders.size === 0 && direct_takers.size === 0 && upstream_takers.size === 0) continue;
        const machines = [...new Set([...feeders, ...direct_takers, ...upstream_takers])].sort(byNumber);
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
        const uses = sectionUsesFrom([chest]);
        if (entity.prototype === "linked-container") {
            const group = linkGroupOf(chest);
            const info = group === null ? undefined : linked_group_info.get(group);
            if (info === undefined) continue;
            const lg_feeders = matchFeeders(info.raw_feeders, info.chests, info.back_visited, uses);
            const chest_list = [...info.chests];
            const lg_takers = matchTakers(info.raw_takers, info.fwd_visited, uses, null, () => ({ certain: chest_list, possible: [] }));
            const machines = [...new Set([...lg_feeders.machines, ...lg_takers.machines])].sort(byNumber);
            if (machines.length > 0) {
                const possible = lg_feeders.possible || lg_takers.possible;
                chest_entries.push({
                    kind: "chest",
                    entity_number: chest,
                    way: "linked",
                    machines,
                    ...(possible && { possible: true as const }),
                });
            }
        } else if (entity.prototype === "logistic-container") {
            const kept_arms = [...(reach.flow_next.get(chest) ?? [])].filter(n => reach.kept_set.has(n));
            const receiverOut = (item: ItemRef | null): FlowState => {
                if (kept_arms.length === 0) return "certain";
                let best: FlowState = "none";
                for (const arm of kept_arms) {
                    const st = filterState(arm, item);
                    if (st === "certain") return "certain";
                    if (st === "open") best = "possible";
                }
                return best;
            };
            const match = matchingLogisticFeeders(chest, receiverOut);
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
