import { type ItemRef, isItemRef, ItemSet, sameItem } from "../../data/item-ref";
import { carriedItemsOf } from "../../entities/traits/build-traits";
import { traitsOf, traitsOfMachine } from "../../entities/traits/traits-of";
import { filterRowsOf } from "../../config/belt-buffer";
import { type WindowCycle } from "../../common/subtick-window-cycle";
import assert from "../../common/assert";
import { configuredPickupLaneLength } from "../../common/belt-pickup-layout";
import { Config } from "../../config";
import { feedersFromOutside, outsideSupplyOf, withoutOutsideSupply } from "../../config/outside-supply";
import { TargetType } from "../../common/enable-control-types";
import { EntityId } from "../../entities";
import { SlotContainer } from "../../entities/chest/slot-container";
import { SlotContainerType } from "../../common/entity-types";
import { beltDropSize, effectiveHandSize } from "../../entities/inserter/inserter";
import { configuredHandSize, inserterSpecFor, rotationTicks } from "../../entities/inserter/metadata/inserter-spec";
import { DEFAULT_INSERTER_QUALITY, InserterType } from "../../entities/inserter/metadata/inserter-type";
import { SharedLaneFeeder } from "./lane-feeder";
import { FactorioDataService, ItemName } from "../../data";
import type { TileSize } from "../../data/factorio-data-types";
import { BuildCopies } from "../sequence/build-copies";
import { Logger } from "../../common/logger";
import { OpenRange } from "../../data-types";
import { clockSeamInputs, type ClockTrialOptions } from "../trial/trial-core";
import { copiesLossRun, copiesTakesRun } from "../plan/run-backend";
import type { RunOptions } from "../plan/unclocked-run-types";
import { alongFlow, laneHasPathPositions, pathPositionOf, takersOf } from "./shared-lane-lanes";
import type { DisturbanceTrialOptions, LossOutcome } from "../trial/disturbance-trial";
import { dropSpotLaneOf } from "../../common/belt-drop-spot";

/** A hand that an inserter put down, at the tick it did */
export interface HandDropped {
    readonly tick: number;
    readonly item: ItemName | null;
    readonly items: number;
}

/** A map direction as a unit step: the way a lane's items flow */
export interface FlowDirection {
    readonly x: number;
    readonly y: number;
}

/** One taker of one copy on a lane of the row, and the stretch of the lane it reaches */
export interface RowTaker {
    /** Which copy of the row, 0 the most upstream, which is the config's own */
    readonly copy: number;
    /** The config's inserter that the copy's taker is a copy of */
    readonly inserter_id: string;
    /** The downstream edge of its reach, in tiles from the lane's entry */
    readonly edge_tiles: number;
    readonly length_tiles: number;
}

/** A lane the copies share, laid out as a row: its takers of every copy, in tiles from its entry */
export interface LaneRow {
    readonly belt_id: number;
    readonly lane: 1 | 2;
    readonly length_tiles: number;
    /** Copies on the lane, the part copy counted as one */
    readonly copies: number;
    /** The way the lane's items move */
    readonly flow: FlowDirection;
    /** Tiles from one copy to the next along the lane */
    readonly step_tiles: number;
    /** Whether the step is the config's `copy_offset`, or one the layout assumed for want of it */
    readonly step_stated: boolean;
    readonly takers: readonly RowTaker[];
    /** The inserters that put the lane's items onto it, where the config states them (`laneFeedersOf`) */
    readonly feeders?: readonly SharedLaneFeeder[];
}

/** The inserters of one copy on one lane of a row (`rowMembersOf`) */
export interface CopyLaneMembers {
    /** The copy, counted from 1 at the lane's entry (the config's own), as a part copy's verdict and a loss count it */
    copy: number;
    /** The ids of the copy's inserters that take from the lane, in the order of the flow */
    takers: string[];
}

/**
 * The inserters of each copy on a lane of a row, copy 1 first: one entry for each copy the row holds, with no takers for a copy
 * that takes from a stock of its own (a run with fewer copies on the lanes, `sharedLaneRunsOf`'s `copies_on_lanes`)
 */
export function rowMembersOf(row: LaneRow): CopyLaneMembers[] {
    return Array.from({ length: row.copies }, (_, index) => ({
        copy: index + 1,
        takers: row.takers.filter(taker => taker.copy === index).map(taker => taker.inserter_id),
    }));
}

/** How a lane of a run of the copies was laid out (`LaneRow`), as a lane row of the result names it: one for each reading and layout that ran */
export interface LaneRowLayout {
    /** The reading of the lanes of unknown end: 0 with each as a dead end, 1 with each the copies share as an infinite end */
    reading: number;
    /** The layout of that reading, counted from 0, one for each way the items move (`sharedLaneRunsOf`) */
    layout_index: number;
    /** The end the lane was run with */
    run_as: "dead_end" | "infinite";
    flow: FlowDirection;
    copies: number;
    step_tiles: number;
    step_stated: boolean;
    members: CopyLaneMembers[];
}

/** The feeders of each lane of a build that has any, by `laneKeyOf` (`laneFeedersOfConfig`) */
export type LaneFeeders = ReadonlyMap<string, readonly SharedLaneFeeder[]>;

const laneKeyOf = (belt_id: number, lane: 1 | 2) => `${belt_id}/${lane}`;

/**
 * The feeders of every lane of a config that states any (`laneFeedersOf`): taken from the config as given, before its
 * outside supply is left out of the build that is clocked, so that the runs of the copies have them
 */
export function laneFeedersOfConfig(config: Config): LaneFeeders {
    return new Map(config.belts.flatMap(belt => ([1, 2] as const).flatMap(lane => {
        const feeders = laneFeedersOf(config, belt.id, lane);
        return feeders.length === 0 ? [] : [[laneKeyOf(belt.id, lane), feeders] as const];
    })));
}

/**
 * The feeders of a lane: the config's outside supply (outside-supply.ts, inserters from a chest nothing drops into) that
 * drops onto the lane, with a drop spot (`drop`) on it. They stand once for the row, upstream of copy 1: the most upstream
 * one at the lane's entry (its `supply_tiles` before copy 1's pickup), the others downstream of it by the distance between
 * their drop positions. Each one's arm is its prototype's and quality's (`rotationTicks`), and its hand and what it puts
 * down at once are those of its kind on the lane (`effectiveHandSize`, `beltDropSize`). Empty where the config states
 * none, or one without a drop spot on the lane: the lane then takes its items as a flow at its supply rate. So does a lane that an inserter with enable windows of its own drops onto:
 * that one is part of every copy, and the feeders beside it alone would give the lane less than it states.
 */
export function laneFeedersOf(config: Config, belt_id: number, lane: 1 | 2): SharedLaneFeeder[] {
    const supply = outsideSupplyOf(config);
    const dropsOntoLane = ({ sink }: Config["inserters"][number]) => sink.type === TargetType.BELT && sink.id === belt_id
        && (sink.drop === undefined || dropSpotLaneOf(sink.drop) === lane);
    const on_lane = config.inserters.flatMap((inserter, index) => supply.inserters.has(index) && dropsOntoLane(inserter)
        && inserter.sink.type === TargetType.BELT && inserter.sink.drop !== undefined
        ? [{ inserter, position: inserter.sink.drop.position }] : []);
    const part_of_the_build = [...feedersFromOutside(config).inserters].some(index => !supply.inserters.has(index) && dropsOntoLane(config.inserters[index]));
    const lane_config = config.belts.find(belt => belt.id === belt_id)?.lanes[lane - 1];
    const item = lane_config?.ingredient;
    if (on_lane.length === 0 || part_of_the_build || lane_config === undefined || item === undefined || item === null) return [];
    const upstream = Math.min(...on_lane.map(it => it.position));
    return on_lane.sort((a, b) => a.position - b.position).map(({ inserter, position }) => {
        const prototype = inserter.prototype ?? InserterType.STACK_INSERTER, quality = inserter.quality ?? DEFAULT_INSERTER_QUALITY;
        const drop_items = beltDropSize(prototype, lane_config.stack_size);
        return {
            spot_tiles: position - upstream, hand_items: effectiveHandSize(configuredHandSize(inserter), item, drop_items), drop_items,
            rotation_ticks: rotationTicks(prototype, quality), pickup_ticks: inserterSpecFor(prototype, quality).machine.pickup.ticks,
        };
    });
}

/** A lane the layout lays out, the way its items move, and whether the copies share it or each copy has a lane of its own */
export interface LaidOutLane {
    readonly belt_id: number;
    readonly lane: 1 | 2;
    readonly flow: FlowDirection;
    /** Whether every copy takes from it; a lane one copy alone takes from holds the takers of the config's copy */
    readonly shared: boolean;
}

/** The lanes laid out as rows, and the copies a run of them holds */
export interface SharedLaneLayout {
    readonly rows: readonly LaneRow[];
    readonly copies: BuildCopies;
}

/** The lane between the entry and the first reach, in tiles, where the lane states no `supply_tiles`: the entry stands a tile upstream of the row */
const ENTRY_TILES = 1;

/** The longer side of an entity in tiles: the config does not say which way a machine is turned */
const longerSide = (size: TileSize) => Math.max(size.tile_width, size.tile_height);

/**
 * The tiles one copy takes along a belt, for a config that gives no spacing and no positions: the longer side of its
 * widest machine or drill, as the game data gives their sizes (a machine that names no prototype has no size). A copy
 * with no machine or drill of known size gets the smallest that the game data has, the nearest that copies can stand.
 */
function copyWidthTiles(config: Config): number {
    const machines = config.machines.flatMap(machine => {
        const prototype = machine.prototype === undefined ? null : FactorioDataService.findCraftingMachine(machine.prototype);
        return prototype === null ? [] : [longerSide(prototype)];
    });
    const drills = (config.drills?.configs ?? []).map(drill => longerSide(FactorioDataService.getMiningDrillSpec(drill.type)));
    const known = [...machines, ...drills];
    if (known.length > 0) return Math.max(...known);
    return Math.min(...[...FactorioDataService.getAllCraftingMachines(), ...FactorioDataService.getAllMiningDrills()].map(longerSide));
}

const includes = (items: readonly ItemRef[], item: ItemRef) => items.some(it => sameItem(it, item));

/**
 * The entities of the config a part copy holds: its share of the takers of each shared lane (`chosen`), with the machines
 * behind them. First the machines, chests and drills that the takers' sinks need, found upstream through what feeds them.
 * Where those machines make no setpoint item (or take it in, for a destroyed setpoint), then every machine that a held
 * machine of the chosen takers feeds, by an inserter, through chests, or because it places its results there, through all
 * stages: whole, with its supplies, its output inserters and the chests they fill. Where they already make it, the later
 * stages stay out. The inserters that take the results of the held machines to a belt or a held machine or chest come with them.
 *
 * A taker of a shared lane that is not chosen stays out, and so does a machine that lacks an ingredient without such
 * takers (`isSupplied`), followed item by item. So a machine that two halves of a copy feed is held whole, and fed by one
 * of them. The part copy also ends before a later stage whose results go only to machines that are left out (`canLeave`):
 * that one would fill up and stop.
 */
function partCopyOf(config: Config, chosen: ReadonlySet<string>, lane_takers: ReadonlySet<string>): Set<string> {
    const endId = (end: { type: string; id: number }) => end.type === "machine" ? EntityId.forMachine(end.id).id
        : end.type === "chest" ? EntityId.forChest(end.id).id : EntityId.forBelt(end.id).id;
    const machines = new Set(config.machines.map(machine => EntityId.forMachine(machine.id).id));
    const chests = new Set((config.chests ?? []).map(chest => EntityId.forChest(chest.id).id));
    /** The infinity chests that hold only what their rows say, or remove the rest: what is put into one leads nowhere */
    const stocks = new Set((config.chests ?? []).filter(chest => chest.type === "infinity-chest"
        && (chest.remove_unfiltered_items === true || filterRowsOf(chest).length > 0)).map(chest => EntityId.forChest(chest.id).id));
    const traits = traitsOf(config), carried = carriedItemsOf(config);
    const madeBy = (id: string) => {
        const node = traits[id];
        return node.kind === "machine" || node.kind === "drill" ? node.yield.results.filter(result => result.product_kind !== "fluid").map(result => result.item) : [];
    };
    /** The items a chest gives without anything put into it: the rows of an infinity chest, or what a car or a silo holds at the start */
    const own_items = new Map((config.chests ?? []).map(chest => [EntityId.forChest(chest.id).id,
        chest.type === "infinity-chest" ? filterRowsOf(chest).filter(row => row.request_count > 0).map(row => row.item_name)
            : "contents" in chest ? (chest.contents ?? []).filter(content => content.count > 0).map(content => content.item) : []] as const));
    const ownItems = (id: string): readonly ItemRef[] => own_items.get(id) ?? [];
    /** The cars, tanks and cargo wagons with slots, as the slots model reads them; one that does not read takes any item */
    const slot_containers = new Map<string, SlotContainer>();
    for (const chest of config.chests ?? []) {
        if (chest.type !== SlotContainerType.CAR && chest.type !== SlotContainerType.TANK && chest.type !== SlotContainerType.CARGO_WAGON) continue;
        try { slot_containers.set(EntityId.forChest(chest.id).id, SlotContainer.fromConfig(chest)); } catch { /* not known: a slot takes any item */ }
    }
    /** The belts of which no lane names its item */
    const blank_belts = new Set(config.belts.filter(belt => belt.lanes.every(lane => lane.ingredient === null)).map(belt => EntityId.forBelt(belt.id).id));
    /** What moves items (`id`: an inserter, a machine that places its results, a drill), between which entities, and which items */
    const all_moves = [
        ...config.inserters.map((inserter, index) => ({ id: EntityId.forInserter(inserter.id ?? index + 1).id, from: endId(inserter.source), to: endId(inserter.sink), items: [...carried(index)] })),
        ...config.machines.flatMap(({ id, result_target }) => result_target === undefined ? [] : [{ id: EntityId.forMachine(id).id, to: endId(result_target) }])
            .map(({ id, to }) => ({ id, from: id, to, items: madeBy(id) })),
        ...(config.drills?.configs ?? []).map(drill => ({ id: EntityId.forDrill(drill.id).id, to: endId(drill.target) }))
            .map(({ id, to }) => ({ id, from: id, to, items: madeBy(id) })),
    ].map(move => ({ ...move, unknown: move.items.length === 0 && (chests.has(move.from) || blank_belts.has(move.from)), items: move.items.filter(item => (!machines.has(move.from) || includes(madeBy(move.from), item))
        // a filter or a machine that places its results can name an item that the machine at the end does not take in
        && (!machines.has(move.to) || traitsOfMachine(traits, move.to).input_limits.limits.some(limit => sameItem(limit.item, item)))) }));
    /** Whether some slot of a container with slots can ever take `item`: a slot it may hold, empty or holding the item, or holding
     * an item that a transfer takes out of the container. A transfer that is not known counts as taking any. */
    const slotCanTake = (id: string, item: ItemRef) => {
        const container = slot_containers.get(id);
        if (container === undefined) return true;
        const outs = all_moves.filter(move => move.from === id);
        const freed = (held: ItemRef) => outs.some(move => move.unknown || includes(move.items, held));
        return container.slot_filters.some((filter, index) => {
            if (!(filter === null || isItemRef(filter) && sameItem(filter, item))) return false;
            const content = container.contents.find(({ slot }) => slot === index + 1);
            return content === undefined || sameItem(content.item, item) || freed(content.item);
        });
    };
    // a chest gives what it has itself and what is brought into it; an infinity chest that supplies items gives only its own;
    // a transfer into a container with slots takes only the items that some slot can take
    for (let changed = true; changed;) {
        changed = false;
        for (const move of all_moves) {
            const kept = move.items.filter(item => slotCanTake(move.to, item));
            if (kept.length < move.items.length) {
                move.items = kept;
                changed = true;
            }
            if (!chests.has(move.from)) continue;
            const into = stocks.has(move.from) ? [] : all_moves.filter(({ to }) => to === move.from);
            const from_outside = !stocks.has(move.from) && into.length === 0 && ownItems(move.from).length === 0;
            if (from_outside || into.some(({ unknown }) => unknown)) continue;
            const items = move.items.filter(item => includes(ownItems(move.from), item) || into.some(it => includes(it.items, item)));
            if (items.length < move.items.length || move.unknown) changed = true;
            move.items = items;
            move.unknown = false;
        }
    }
    /** The transfers that can happen. One without items is one whose items are not known; a taker of a shared lane always stays in the list */
    const moves = all_moves.filter(({ id, items, unknown }) => unknown || items.length > 0 || lane_takers.has(id));
    type Move = typeof moves[number];
    const notChosen = ({ id }: Move) => lane_takers.has(id) && !chosen.has(id);
    /** The machines that the takers bring things into, straight or through chests only: a chest is passed on, a machine ends it.
     * What is put into an infinity chest leads nowhere; `null` is an item that is not known, which counts as any. */
    const broughtInto = (takers: readonly Move[]) => {
        const found = new Set<string>(), seen = new Set<string>();
        const follow = (to: string, items: readonly ItemRef[] | null) => {
            if (items !== null && items.length === 0) return;
            if (machines.has(to)) { found.add(to); return; }
            if (!chests.has(to) || stocks.has(to)) return;
            const key = `${to} ${items === null ? "*" : items.map(item => `${item.quality} ${item.name}`).join(",")}`;
            if (seen.has(key)) return;
            seen.add(key);
            for (const next of moves) {
                if (next.from !== to) continue;
                follow(next.to, items === null || next.items.length === 0 ? items : next.items.filter(item => includes(items, item)));
            }
        };
        for (const taker of takers) follow(taker.to, taker.items.length === 0 ? null : taker.items);
        return found;
    };
    /** The machines that a taker of the other half brings things into, and no taker of this half does: they are the other half's, not a later stage of this one */
    const takers = moves.filter(move => lane_takers.has(move.id));
    const of_this = broughtInto(takers.filter(taker => chosen.has(taker.id)));
    const other_half = new Set([...broughtInto(takers.filter(taker => !chosen.has(taker.id)))].filter(id => !of_this.has(id)));

    const keyOf = (id: string, item: ItemRef) => `${id} ${item.quality} ${item.name}`;
    /** Each item that is brought into a machine or a chest, with what brings it */
    const needs = [...machines, ...chests].filter(id => !stocks.has(id)).flatMap(id => {
        const into = moves.filter(move => move.to === id);
        return [...new ItemSet(into.flatMap(move => move.items))].map(item => ({ id, item, key: keyOf(id, item), into: into.filter(move => includes(move.items, item)) }));
    });
    /** The needs that `joins` takes in, asked again until none is added */
    const grown = (joins: (need: typeof needs[number], set: ReadonlySet<string>) => boolean) => {
        const set = new Set<string>();
        for (let size = -1; size < set.size;) {
            size = set.size;
            for (const need of needs) if (joins(need, set)) set.add(need.key);
        }
        return set;
    };
    /** The needs with a taker that is not chosen anywhere upstream, but for what a chest holds itself: every other one is there */
    const in_doubt = grown(({ id, item, into }, set) => !includes(ownItems(id), item) && into.some(move => notChosen(move) || set.has(keyOf(move.from, item))
        || (machines.has(move.from) && needs.some(need => need.id === move.from && set.has(need.key)))));
    /** The ingredients that only the machine itself gives back to itself, straight or through chests */
    const own = new Set([...machines].flatMap(id => [...grown(({ item, into }, set) => into.every(move => move.from === id || (chests.has(move.from) && set.has(keyOf(move.from, item)))))]
        .filter(key => key.startsWith(`${id} `))));
    const isThere = (key: string, set: ReadonlySet<string>) => !in_doubt.has(key) || set.has(key);
    const isSupplied = (id: string, set: ReadonlySet<string>) => moves.some(move => move.to === id && chosen.has(move.id))
        || needs.every(need => need.id !== id || own.has(need.key) || isThere(need.key, set));
    const there = grown(({ item, into }, set) => into.some(move => !notChosen(move) && (machines.has(move.from) ? isSupplied(move.from, set)
        : !chests.has(move.from) || isThere(keyOf(move.from, item), set))));
    const left_out = new Set([...machines].filter(id => !isSupplied(id, there)));
    const staysOut = (move: Move) => notChosen(move) || left_out.has(move.from)
        || (chests.has(move.from) && move.items.length > 0 && !move.items.some(item => isThere(keyOf(move.from, item), there)));

    let held = new Set<string>(chosen);
    /** What `reach` went through: a machine by its id, a chest by each item that is taken from it */
    let reached = new Set<string>();
    /** Holds a machine with all that feeds it, or a chest with what brings `items` into it (all, where no item is known), but for what stays out */
    const reach = (id: string, items: readonly ItemRef[]) => {
        const by_item = chests.has(id) && items.length > 0;
        const wanted = items.filter(item => !reached.has(keyOf(id, item)));
        if (by_item ? wanted.length === 0 : reached.has(id)) return;
        for (const key of by_item ? wanted.map(item => keyOf(id, item)) : [id]) reached.add(key);
        held.add(id);
        if (stocks.has(id)) return;
        for (const move of moves) {
            if (move.to !== id || staysOut(move)) continue;
            const brought = by_item ? move.items.filter(item => includes(wanted, item)) : move.items;
            if (by_item && move.items.length > 0 && brought.length === 0) continue;
            if (machines.has(move.from) || chests.has(move.from)) reach(move.from, brought);
            held.add(move.id);
        }
    };
    for (const { id, to, items } of moves) if (chosen.has(id) && (machines.has(to) || chests.has(to))) reach(to, items);
    /** Where a machine puts its results, and through chests, where the inserters that carry each item bring it (`null`: an item that is not known) */
    const sinksOf = (id: string) => {
        const sinks: { to: string; item: ItemRef | null }[] = [], seen = new Set<string>();
        const follow = ({ to }: Move, item: ItemRef | null) => {
            const key = item === null ? to : keyOf(to, item);
            if (seen.has(key)) return;
            seen.add(key);
            sinks.push({ to, item });
            if (!chests.has(to) || stocks.has(to)) return;
            for (const next of moves) if (next.from === to && (item === null || includes(next.items, item))) follow(next, item);
        };
        for (const move of moves) if (move.from === id) for (const item of move.items.length > 0 ? move.items : [null]) follow(move, item);
        return sinks;
    };
    const pipe_outputs = new Set((config.fluid_topology?.machines ?? []).filter(({ boxes }) => boxes.some(box => box.role === "output"))
        .map(({ machine_id }) => EntityId.forMachine(machine_id).id));
    /** Whether a machine's results leave it: by a pipe, or to a belt, a held machine, or a chest that is never full or that nothing takes them from */
    const canLeave = (id: string) => {
        const sinks = sinksOf(id);
        return pipe_outputs.has(id) || sinks.length === 0 || sinks.some(({ to, item }) => machines.has(to) ? held.has(to)
            : !chests.has(to) || stocks.has(to) || !moves.some(move => move.from === to && (item === null || includes(move.items, item))));
    };
    const first_stage = held, first_reached = reached;
    // the setpoint's item, made by a machine of the first stage (or taken into one, for a destroyed setpoint). Such a half already
    // delivers, so its share is the first stage; a later machine would add the output of a row that it holds only in part
    const setpoint_item = config.setpoint.item, destroyed = config.setpoint.counts === "destroyed";
    const delivers = [...first_stage].some(id => machines.has(id) && (destroyed
        ? traitsOfMachine(traits, id).input_limits.limits.some(limit => sameItem(limit.item, setpoint_item))
        : traitsOfMachine(traits, id).yield.results.some(result => sameItem(result.item, setpoint_item))));
    let stuck: string[];
    // each round leaves out the later machines whose results cannot leave, and with them what only they need
    do {
        held = new Set(first_stage);
        reached = new Set(first_reached);
        const fed = new Set<string>();
        // where the first stage makes no setpoint item, the walk starts from the machines that the chosen takers bring things
        // into, and brings in the machines they feed, so that the half delivers something
        const downstream = new Set(delivers ? [] : [...of_this].filter(id => first_stage.has(id)));
        // a set gives the entities added while it is read, so this goes on through all stages
        for (const id of downstream) {
            for (const { to } of sinksOf(id)) if (machines.has(to) && !left_out.has(to) && !other_half.has(to)) { fed.add(to); downstream.add(to); reach(to, []); }
        }
        for (const id of fed) for (const { to } of sinksOf(id)) if (chests.has(to)) held.add(to);
        stuck = [...held].filter(id => machines.has(id) && !first_stage.has(id) && !canLeave(id));
        for (const id of stuck) left_out.add(id);
    } while (stuck.length > 0);
    const brought_keys = new Set(needs.map(need => need.key)), filled = new Set<string>();
    /** Whether an item is in the place that a transfer takes it from: in a chest, only when something held brings it there, or nothing in the build does */
    const isIn = (from: string, item: ItemRef) => !chests.has(from) || includes(ownItems(from), item) || !brought_keys.has(keyOf(from, item)) || filled.has(keyOf(from, item));
    // a chest can be filled by an inserter that this adds, so it goes on until none is added
    for (let size = -1; size < held.size + filled.size;) {
        size = held.size + filled.size;
        for (const { id, item, key, into } of needs) {
            if (chests.has(id) && into.some(move => held.has(move.id) && isIn(move.from, item))) filled.add(key);
        }
        for (const move of moves) {
            if (held.has(move.from) && !staysOut(move) && (move.items.length === 0 || move.items.some(item => isIn(move.from, item)))
                && (held.has(move.to) || move.to.startsWith("belt"))) held.add(move.id);
        }
    }
    for (const machine of config.machines) {
        if (held.has(EntityId.forMachine(machine.id).id) && machine.result_target !== undefined) held.add(endId(machine.result_target));
    }
    for (const belt of config.belts) held.add(EntityId.forBelt(belt.id).id);
    return held;
}

/**
 * The lanes `lanes` names laid out as rows, and the copies a run of them holds: copies stand in a row along every lane
 * they share, `copy_offset` apart, or end to end from the config's positions when it is unset, else one copy's width
 * apart; a part copy
 * holds that part of a copy's takers on each lane, rounded up for each taker, with the machines behind them (`partCopyOf`).
 *
 * If every taker states a path position, its reach is centered there. Otherwise, a taker's place is its map position
 * along the flow: an inserter beside a straight belt reaches the middle of that tile.
 * The copies stand downstream of each other in the order they are numbered, the copy of the config first; the part copy
 * stands last, with the takers of it that stand furthest upstream (`partCopyOf`).
 *
 * A lane one copy alone takes from (per copy, or a build of one copy) holds the takers of the config's copy only.
 * It needs no spacing along it, and may run across `copy_offset`; a lane that more than one copy shares needs one.
 *
 * A config without the positions of a lane's takers has the takers of a copy a tile apart in the config's order, and the
 * copies one copy's width apart (`copyWidthTiles`), unless `copy_offset` says how far apart they stand. The width is
 * never less than a tile for each taker, so that the takers of two copies never stand on one tile.
 *
 * The lane starts where its items come on: its `supply_tiles` before the middle of copy 1's pickup tile, so that the belt
 * from the feeders to copy 1 and its stock are on the lane, and a supply stop stops the items there, as the game's
 * feeders do. A lane that states none starts a tile before the first reach.
 */
export function sharedLaneLayoutOf(config: Config, lanes: readonly LaidOutLane[], lane_feeders?: LaneFeeders): SharedLaneLayout {
    const offset = config.setpoint.copy_offset;
    const copies = config.setpoint.copies;
    const whole = Math.floor(copies), part = copies - whole;

    const copy_width = offset === undefined ? copyWidthTiles(config) : 0;
    const laid = lanes.flatMap(({ belt_id, lane, flow, shared }) => {
        const belt = config.belts.find(it => it.id === belt_id);
        const item = belt?.lanes[lane - 1]?.ingredient;
        if (belt === undefined || item === undefined || item === null) return [];
        const along = (position: { x: number; y: number }) => alongFlow(position, flow);
        const of_lane = takersOf(config, belt_id, lane);
        if (of_lane.length === 0) return [];
        const path_ordered = laneHasPathPositions(config, belt_id, lane);
        const positioned = of_lane.every(({ inserter }) => inserter.position !== undefined);
        const takers = of_lane.map(({ inserter, index }, order) => ({
            inserter_id: EntityId.forInserter(inserter.id ?? index + 1).id,
            at: path_ordered ? pathPositionOf(inserter.source, lane)! : positioned ? along(inserter.position!) : order,
            length: inserter.source.type === "belt"
                ? configuredPickupLaneLength(inserter.source, lane) : 1,
        })).sort((a, b) => a.at - b.at);
        const positions = [...config.machines, ...config.inserters, ...(config.chests ?? []), ...(config.drills?.configs ?? [])]
            .flatMap(entity => "position" in entity && entity.position !== undefined ? [along(entity.position)] : []);
        // one copy to the next, along the flow: copy_offset where it is given, else the copy's own length from its
        // positions, else the width of a copy
        const step = offset !== undefined ? Math.abs(along(offset))
            : positioned ? Math.max(...positions) - Math.min(...positions) + 1 : Math.max(copy_width, takers.length);
        // the step places the copies after the first, so only a lane that more than one copy shares needs it: a lane one copy
        // alone takes from may run any way, across copy_offset too
        assert(step > 0 || !(shared && copies > 1), `The copies on lane ${lane} of belt ${belt_id} need copy_offset along the lane`);
        return [{ belt_id, lane, flow, shared, takers, step, item, supply_tiles: belt.lanes[lane - 1].supply_tiles }];
    });

    // the part copy: its share of each shared lane's takers, those furthest upstream, and what they need
    const shared_lanes = laid.filter(it => it.shared);
    const lane_takers = new Set(shared_lanes.flatMap(it => it.takers.map(taker => taker.inserter_id)));
    const chosen = new Set(shared_lanes.flatMap(it => it.takers.slice(0, Math.ceil(part * it.takers.length - 1e-9)).map(taker => taker.inserter_id)));
    const part_copy = part > 0 && shared_lanes.length > 0 ? partCopyOf(config, chosen, lane_takers) : null;
    const copy_count = shared_lanes.length === 0 ? 1 : whole + (part_copy !== null ? 1 : 0);

    const rows = laid.map(({ belt_id, lane, flow, shared, takers, step, supply_tiles }) => {
        const placed: { copy: number; inserter_id: string; middle: number; low: number; high: number }[] = [];
        for (let copy = 0; copy < (shared ? copy_count : 1); copy++) {
            const of_copy = copy < whole ? takers : takers.filter(taker => part_copy!.has(taker.inserter_id));
            for (const taker of of_copy) {
                const middle = taker.at + copy * step;
                placed.push({ copy, inserter_id: taker.inserter_id, middle, low: middle - taker.length / 2, high: middle + taker.length / 2 });
            }
        }
        // the lane starts where the items come onto it: the supply length before copy 1's pickup tile, the first taker's
        // middle, where the config states it (the schema refuses one inside a pickup); else a tile before the first reach
        const first_reach = Math.min(...placed.map(it => it.low));
        const entry = supply_tiles === undefined ? first_reach - ENTRY_TILES : placed[0].middle - supply_tiles;
        assert(entry <= first_reach + 1e-9, `Lane ${lane} of belt ${belt_id} states supply_tiles ${supply_tiles}, which puts its supply inside copy 1's pickup`);
        const end = Math.max(...placed.map(it => it.high));
        const feeders = lane_feeders?.get(laneKeyOf(belt_id, lane)) ?? laneFeedersOf(config, belt_id, lane);
        return {
            belt_id, lane, flow, copies: shared ? copy_count : 1, length_tiles: end - entry, step_tiles: step, step_stated: offset !== undefined,
            takers: placed.map(it => ({ copy: it.copy, inserter_id: it.inserter_id, edge_tiles: it.high - entry, length_tiles: it.high - it.low })),
            ...(feeders.length > 0 && { feeders }),
        };
    });
    const later = Array.from({ length: copy_count - 1 }, (_, index): "whole" | ReadonlySet<string> => index + 1 < whole ? "whole" : part_copy!);
    return { rows, copies: { later } };
}

/**
 * Whether the layout's partial copy holds takers chosen by the config's array order: it has a partial copy, and a lane the
 * copies share has two or more takers in a copy, which neither all state a path position nor all stand at a map position;
 * or two of them stand at one place along the flow (inserters on both sides of the belt), one in the partial copy and one
 * not, so that which of them is upstream is the array's order. Its members are then assumed (FIO-6), and the verdict of the
 * copies says so ("copy membership assumed").
 */
export function copyMembershipAssumed(config: Config, layout: SharedLaneLayout): boolean {
    const part = layout.copies.later.find(holds => holds !== "whole");
    if (part === undefined) return false;
    const inserterOf = (id: string) => config.inserters.find((inserter, index) => EntityId.forInserter(inserter.id ?? index + 1).id === id);
    return layout.rows.some(row => {
        const first = row.takers.filter(taker => taker.copy === 0);
        if (row.copies < 2 || first.length < 2) return false;
        const inserters = first.map(taker => inserterOf(taker.inserter_id));
        const path_ordered = laneHasPathPositions(config, row.belt_id, row.lane);
        if (!path_ordered && !inserters.every(inserter => inserter?.position !== undefined)) return true;
        const at = first.map((_, k) => path_ordered ? pathPositionOf(inserters[k]!.source, row.lane)! : alongFlow(inserters[k]!.position!, row.flow));
        return first.some((taker, k) => first.some((other, j) => part.has(taker.inserter_id) && !part.has(other.inserter_id)
            && Math.abs(at[k] - at[j]) < 1e-9));
    });
}

/**
 * Where a row's lane is cut into lines (`SharedLaneLines`), in tiles from its entry: the lane's `underground_entrances`, which
 * the config states in tiles from the middle of copy 1's pickup tile (the most upstream taker of the config's copy). An
 * entrance at or upstream of the lane's entry is left out: the stretch before it is not part of the lane. Null for a lane
 * that states none, or a row of one copy (whose lane is no row of copies). An entrance at or past the lane's end, the last
 * copy's reach, is refused.
 */
export function lineEndsOf(row: LaneRow, entrances: readonly number[] | undefined): number[] | null {
    if (entrances === undefined || row.copies < 2) return null;
    const first = row.takers[0];
    const middle = first.edge_tiles - first.length_tiles / 2;
    const cuts = entrances.map(entrance => middle + entrance);
    const past = entrances.filter((_, at) => cuts[at] >= row.length_tiles - 1e-9);
    assert(past.length === 0, `Lane ${row.lane} of belt ${row.belt_id} states underground entrances at ${past.join(", ")} tiles from copy 1's pickup, `
        + `at or past the lane's end at ${row.length_tiles - middle} tiles, the last copy's reach. Remove them: only an entrance with an exit `
        + "after it, upstream of the last copy, cuts the lane.");
    const inside = cuts.filter(cut => cut > 1e-9);
    return inside.length === 0 ? null : inside;
}

/** The per-copy takes, stops, hand movements and output belt from one run on all the shared lanes. */
export function runOnSharedLanes(config: Config, windows: Map<string, OpenRange[]>, window_cycle: WindowCycle,
    layout: SharedLaneLayout, window_cycles: number, logger: Logger,
    ends?: { item: ItemRef; inserter_ids: ReadonlySet<number> } | null): ReturnType<typeof copiesTakesRun> {
    const input = copiesSpanSeamInput(config, windows, window_cycle, layout, window_cycles, logger);
    return copiesTakesRun(ends === undefined ? input : { ...input, layout: { ...layout,
        record_ends: ends === null ? null : [ends.item, [...ends.inserter_ids]] } });
}

/** The config a run of the copies is made on (`runOnSharedLanes`), from the config without its outside supply: its clock windows not derived */
function copiesRunConfigOf(clocked: Config): Config {
    return { ...clocked, overrides: { ...clocked.overrides, derive_clock_windows: false } };
}

/**
 * The shared-lane run uses the layout's copy count and aligns its fill to whole windows.
 */
function copiesRunOptionsOf(layout: SharedLaneLayout, window_cycles: number, disturbance_trial?: DisturbanceTrialOptions,
    go_on_at?: RunOptions["go_on_at"], membership_assumed = false): ClockTrialOptions {
    return {
        simulate_window_cycles: window_cycles, record_histories: false, factorio_states: false, build_copies: layout.copies,
        align_fill: true,
        ...(disturbance_trial !== undefined && { disturbance_trial: { ...disturbance_trial,
            copies: { lanes: [], ...(membership_assumed && { membership_assumed: true as const }) } } }),
        ...(go_on_at !== undefined && { go_on_at }),
    };
}

/**
 * What the loss trials on the copies found (`runOnSharedLanes(...).disturbance_trial` with no reader of the caller): the run of
 * the copies, through the run backend's hook above the run seam (plan/run-backend.ts `copiesLossRun`). With no backend installed
 * it is `runOnSharedLanes` as it is. The hook is given the run's seam input, made by the same steps `runOnSharedLanes` and
 * `runClockOnBuild` take before the seam (`clockSeamInputs`), and the layout, which the core expands itself.
 */
export function lossOutcomeOnSharedLanes(
    config: Config,
    windows: Map<string, OpenRange[]>,
    window_cycle: WindowCycle,
    layout: SharedLaneLayout,
    window_cycles: number,
    logger: Logger,
    disturbance_trial: DisturbanceTrialOptions,
): LossOutcome {
    return copiesLossRun(copiesLossSeamInput(config, windows, window_cycle, layout, window_cycles, logger, disturbance_trial));
}

/**
 * The seam input of the ladder run of the copies `runOnSharedLanes` makes with these arguments, a reader and its stops
 * (`go_on_at`, its `goOn` the caller's: the request sends the stop asked in its place), and no loss trials: as
 * `copiesLossSeamInput`, through `clockSeamInputs`, with the layout as given
 */
export function ladderSeamInput(config: Config, windows: Map<string, OpenRange[]>, window_cycle: WindowCycle, layout: SharedLaneLayout,
    window_cycles: number, logger: Logger, go_on_at: NonNullable<RunOptions["go_on_at"]>): CopiesSeamOf {
    const options = copiesRunOptionsOf(layout, window_cycles, undefined, go_on_at);
    const [seam_config, seam_options] = clockSeamInputs(copiesRunConfigOf(withoutOutsideSupply(config)), windows, window_cycle, logger, options);
    return { config: seam_config, options: seam_options, layout, record_config: config };
}

/**
 * A run of the copies as the hooks above the run seam rebuild it: the seam's config and options, the layout as given, and the
 * config `runOnSharedLanes` was given (`record_config`), which its `installSharedLanes` reads
 */
interface CopiesSeamOf {
    config: Config;
    options: RunOptions;
    layout: SharedLaneLayout;
    record_config: Config;
}

/**
 * The seam input of the span run of the copies `runOnSharedLanes` makes with these arguments and a reader (`copiesSpanOf`), no
 * stops and no loss trials: as `ladderSeamInput`, with no `go_on_at`
 */
export function copiesSpanSeamInput(config: Config, windows: Map<string, OpenRange[]>, window_cycle: WindowCycle, layout: SharedLaneLayout,
    window_cycles: number, logger: Logger): CopiesSeamOf {
    const options = copiesRunOptionsOf(layout, window_cycles);
    const [seam_config, seam_options] = clockSeamInputs(copiesRunConfigOf(withoutOutsideSupply(config)), windows, window_cycle, logger, options);
    return { config: seam_config, options: seam_options, layout, record_config: config };
}

/**
 * The config, run options and shared-lane layout of a loss trial before it selects any early stops.
 */
export function copiesLossSeamInput(config: Config, windows: Map<string, OpenRange[]>, window_cycle: WindowCycle, layout: SharedLaneLayout,
    window_cycles: number, logger: Logger, disturbance_trial: DisturbanceTrialOptions): CopiesSeamOf {
    const options = copiesRunOptionsOf(layout, window_cycles, disturbance_trial, undefined, copyMembershipAssumed(config, layout));
    const [seam_config, seam_options] = clockSeamInputs(copiesRunConfigOf(withoutOutsideSupply(config)), windows, window_cycle, logger, options);
    return { config: seam_config, options: seam_options, layout, record_config: config };
}
