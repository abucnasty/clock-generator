import type { Config } from "../../config/schema";
import { fraction } from "../../data-types/fraction";
import type { PlannerNode } from "../../data-types/planner-facts";
import { lineEndsOf, sharedLaneRunsOf, type SharedLaneLayout } from "../shared-lanes/shared-lane-layout";
import { BeltLane, PARTS_PER_TILE, STACK_PARTS } from "./belt-lane";
import { itemKey, type BuildModel, type InserterItem, type ModelInserter } from "./build-model";
import { reachKey, type LaneReach, type SharedLanes } from "./walk-state";

/** An inserter of a copy with the one of the first copy that it stands for */
interface CopyInserter extends ModelInserter {
    readonly copy: number;
    readonly original_id: string;
}

interface AllCopies extends BuildModel {
    readonly inserters: readonly CopyInserter[];
}

/** What an inserter of a copy takes from the shared lanes */
export interface LaneTaker {
    readonly inserter: CopyInserter;
    readonly item: InserterItem;
    readonly reaches: LaneReach[];
}

/** The shared lanes, full and before their first tick, with all that take from them */
export interface LaneRun extends SharedLanes {
    readonly takers: readonly LaneTaker[];
}

/** A build with all its copies in one model, which share the nodes of the belt lanes */
export interface CopiesModel {
    readonly model: AllCopies;
    /** The copies, a part copy counted as one */
    readonly copies: number;
    /** What the part copy has of a copy, null where all copies are whole. It is the last one. */
    readonly part: ReadonlySet<string> | null;
    /**
     * New lanes for a walk, for each way in which they can lie: a lane whose end is not known has a dead end or none, and one
     * whose direction is not known runs either way.
     */
    readonly ways: readonly (() => LaneRun)[];
}

const isLane = (node: PlannerNode | undefined) => node?.kind === "lane";

/** The model of one copy as many times as there are copies. The names of a later copy have its number at the end. */
function modelOfCopies(model: BuildModel, copies: number, part: ReadonlySet<string> | null): AllCopies {
    const nodes = new Map([...model.nodes].filter(([, node]) => isLane(node))), inserters: CopyInserter[] = [], placements: BuildModel["placements"][number][] = [];
    for (let copy = 0; copy < copies; copy++) {
        const nameOf = (id: string) => copy === 0 || isLane(model.nodes.get(id)) ? id : `${id}#${copy}`;
        const has = (id: string) => part === null || copy < copies - 1 || part.has(id);
        for (const [key, node] of model.nodes) {
            if (isLane(node) || !has(key)) continue;
            nodes.set(nameOf(key), { ...node, key: nameOf(key), entity: nameOf(node.entity) });
        }
        for (const inserter of model.inserters) {
            if (!has(inserter.id)) continue;
            const items = inserter.items.map(item => ({ ...item, from: nameOf(item.from), to: nameOf(item.to), from_lanes: item.from_lanes.map(nameOf) }));
            inserters.push({ ...inserter, id: nameOf(inserter.id), items, copy, original_id: inserter.id });
        }
        for (const placement of model.placements) {
            if (has(placement.placer)) placements.push({ ...placement, placer: nameOf(placement.placer), to: nameOf(placement.to) });
        }
    }
    return { facts: model.facts, nodes, inserters, placements };
}

/** The lanes of a layout that more than one inserter takes from, with their takers, each of which has its nearest lane first */
function laneRunOf(under: Config, layout: SharedLaneLayout, model: AllCopies, copies: number): LaneRun {
    const lanes = new Map<BeltLane, string>(), takers = new Map<string, LaneTaker>();
    for (const row of layout.rows) {
        if (row.copies * row.takers.length < 2) continue;
        const facts = under.belts.find(it => it.id === row.belt_id)!.lanes[row.lane - 1];
        const key = `belt:${row.belt_id}/lane:${row.lane}`, node = model.nodes.get(key);
        if (node?.kind !== "lane") continue;
        const speed = node.lane.tiles_per_tick * PARTS_PER_TILE, most = speed / STACK_PARTS * facts.stack_size, is_endless = facts.lane_end?.kind === "infinite";
        const lane = new BeltLane({
            speed, stack: facts.stack_size, supply: facts.supply_rate === undefined ? most : fraction(facts.supply_rate).toDecimal() / 60, drain: is_endless ? most : 0,
            length_tiles: row.length_tiles, line_ends: is_endless ? null : lineEndsOf(row, facts.underground_entrances),
        });
        const lane_item = itemKey(facts.ingredient!);
        lanes.set(lane, lane_item);
        for (const { copy, inserter_id, edge_tiles, length_tiles } of row.takers) {
            const inserter = model.inserters.find(it => it.copy === copy && it.original_id === inserter_id);
            const item = inserter?.items.find(it => it.key === lane_item);
            if (!inserter || !item) continue;
            const taker = takers.get(reachKey(inserter.id, lane_item)) ?? { inserter, item, reaches: [] };
            const reach = { lane, edge: Math.round(edge_tiles * PARTS_PER_TILE), length: Math.round(length_tiles * PARTS_PER_TILE) };
            const { source } = inserter.config;
            if ("near_lane" in source && source.near_lane === row.lane) taker.reaches.unshift(reach);
            else taker.reaches.push(reach);
            takers.set(reachKey(inserter.id, lane_item), taker);
        }
    }
    return { copies, lanes, takers: [...takers.values()], reaches: new Map([...takers].map(([key, { reaches }]) => [key, reaches])) };
}

/** The build with all its copies, null where they share no lane that can be laid out */
export function copiesModelOf(config: Config, model: BuildModel): CopiesModel | null {
    let runs: ReturnType<typeof sharedLaneRunsOf>;
    try {
        runs = sharedLaneRunsOf(config);
    } catch {
        return null;
    }
    if (!runs.lanes.some(it => it.shared)) return null;
    // every way has the same copies
    const { later } = runs.readings[0].layouts[0].copies, copies = 1 + later.length;
    const part = later.find(it => it !== "whole") ?? null, all = modelOfCopies(model, copies, part);
    return { model: all, copies, part, ways: runs.readings.flatMap(({ under, layouts }) => layouts.map(layout => () => laneRunOf(under, layout, all, copies))) };
}
