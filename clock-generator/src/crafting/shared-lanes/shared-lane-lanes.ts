import { laneEndsBeforePickup } from "../../common/belt-pickup-layout";
import type { Config } from "../../config/schema";
import { FlowAcrossCopySpacingError, FlowAcrossCopySpacingIssue } from "../../config/errors";
import { feedersFromOutside } from "../../config/outside-supply";
import { beltTakersOf, laneFactsOfConfig } from "../../entities/traits/build-traits";
import { FlowDirection, LaneEnd } from "../../entities/traits/lane-facts";

/**
 * The lanes the check of the shared lanes runs (shared-lane-verdict.ts), and how far along a lane's flow a place on the
 * map is (shared-lane-layout.ts). Apart from the check, so that the config can be refused on the same lanes and the same
 * distances before any run.
 */

/** A lane the model runs: whether the copies share it, its end, and the way its items move where the config states it */
export interface ModelLane {
    belt_id: number;
    lane: 1 | 2;
    /** Whether its takers take from it together (`takenTogether`): those of the copies, or several of one copy */
    shared: boolean;
    stated: LaneEnd;
    flow: FlowDirection | null;
    path_ordered?: true;
}

/** How far along the flow a place on the map is, in tiles: the distance between two copies along a lane is that of their offset */
export function alongFlow(position: { x: number; y: number }, flow: FlowDirection): number {
    return position.x * flow.x + position.y * flow.y;
}

/** The belts an inserter of the config drops onto; one from a chest nothing fills (`feedersFromOutside`) drops onto none of the build's own */
export function droppedOnto(config: Config): Set<number> {
    const from_outside = feedersFromOutside(config).inserters;
    return new Set(config.inserters.flatMap((inserter, index) => inserter.sink.type === "belt" && !from_outside.has(index) ? [inserter.sink.id] : []));
}

type Takers = ReturnType<typeof beltTakersOf>;

/**
 * The inserters of the config that take the item of a lane of a belt from it (its takers), each with its place in the
 * config's list: none where the lane has no item. An inserter with a path position on the other lane alone is no taker of
 * this one: the lane ends before it.
 */
export function takersOf(config: Config, belt_id: number, lane: 1 | 2): Takers {
    const item = config.belts.find(belt => belt.id === belt_id)?.lanes[lane - 1]?.ingredient;
    return item === undefined || item === null ? []
        : beltTakersOf(config, belt_id, item).filter(({ inserter: { source } }) =>
            source.type !== "belt" || !laneEndsBeforePickup(source, lane));
}

/** The stated midpoint of an inserter's reach, along the configured lane. */
export function pathPositionOf(source: Config["inserters"][number]["source"], lane: 1 | 2): number | undefined {
    return source.type === "belt" ? source.path_position?.[lane === 1 ? "1" : "2"] : undefined;
}

/** Path order is known only with a position for every taker of the lane. */
export function laneHasPathPositions(config: Config, belt_id: number, lane: 1 | 2, takers: Takers = takersOf(config, belt_id, lane)): boolean {
    return takers.length > 0 && takers.every(({ inserter }) => pathPositionOf(inserter.source, lane) !== undefined);
}

/** Each lane of the config's belts with an item and a taker of it, with its takers */
function lanesWithTakersOf(config: Config): { belt_id: number; lane: 1 | 2; takers: Takers }[] {
    return config.belts.flatMap(belt => ([1, 2] as const).map(lane => ({ belt_id: belt.id, lane, takers: takersOf(config, belt.id, lane) })))
        .filter(({ takers }) => takers.length > 0);
}

/** The lanes a belt pickup of the config takes an item from: each belt's lanes with an item and a taker of it */
export function takenLanesOf(config: Config): { belt_id: number; lane: 1 | 2 }[] {
    return lanesWithTakersOf(config).map(({ belt_id, lane }) => ({ belt_id, lane }));
}

/**
 * Whether the distance between the takers of a lane is not known: in a build of one copy, a lane that several takers take
 * from and at least one of them has no position. The model does not run such a lane with its takers together
 * (`modelLanesOf`), and its row says why (`taker_spacing_unknown`, checked-lanes.ts). With more than one copy the copies
 * stand apart by `copy_offset` or the width of a copy, and the takers of a copy without positions a tile apart
 * (shared-lane-layout.ts).
 */
export function takerSpacingUnknown(config: Config, belt_id: number, lane: 1 | 2, takers: Takers = takersOf(config, belt_id, lane)): boolean {
    return !(config.setpoint.copies > 1) && takers.length >= 2 && takers.some(({ inserter }) => inserter.position === undefined)
        && !laneHasPathPositions(config, belt_id, lane, takers);
}

/**
 * Whether the takers of a lane the copies share take from it together: two or more of them, counting the takers of every
 * copy on the lane (those of the config, each standing where its position puts it, times the copies, a part copy counted
 * as one). Then the check runs the lane with every one of them on it: the copies `copy_offset` apart, the takers of a copy
 * where their positions put them (shared-lane-layout.ts). A build of one copy with one taker of the lane has none.
 */
export function takenTogether(config: Config, belt_id: number, lane: 1 | 2, takers: Takers = takersOf(config, belt_id, lane)): boolean {
    return takers.length * Math.ceil(config.setpoint.copies) >= 2;
}

/** The lanes the model judges (see shared-lane-verdict.ts) */
export function modelLanesOf(config: Config): ModelLane[] {
    const facts = laneFactsOfConfig(config);
    const dropped = droppedOnto(config);
    return lanesWithTakersOf(config).flatMap(({ belt_id, lane, takers }) => {
        if (dropped.has(belt_id)) return [];
        const lane_facts = facts.of(belt_id, lane);
        // a lane of one copy whose takers' distance is not known is not run with them together: as one copy alone, where its end is unknown
        const shared = lane_facts.sharing === "shared" && takenTogether(config, belt_id, lane, takers) && !takerSpacingUnknown(config, belt_id, lane, takers);
        if (!shared && lane_facts.lane_end.kind !== "unknown") return [];
        return [{ belt_id, lane, shared, stated: lane_facts.lane_end, flow: lane_facts.flow_direction,
            ...(laneHasPathPositions(config, belt_id, lane, takers) && { path_ordered: true as const }) }];
    });
}

/**
 * The belts that state a flow direction across `copy_offset` on a lane the copies share and the check runs: the copies
 * would stand no distance apart along the lane (`alongFlow` of the offset is 0), which the check cannot lay out. None
 * where the config gives no offset, an offset of 0 or one copy, or the belt states no flow direction.
 */
export function flowsAcrossCopySpacing(config: Config): FlowAcrossCopySpacingIssue[] {
    const offset = config.setpoint.copy_offset;
    // the offset places the copies after the first: a build of one copy has none to place, whatever its takers
    if (offset === undefined || (offset.x === 0 && offset.y === 0) || !(config.setpoint.copies > 1)) return [];
    const across = modelLanesOf(config).filter(lane => lane.shared && lane.flow !== null && alongFlow(offset, lane.flow) === 0);
    return config.belts.flatMap(belt => {
        const lanes = across.filter(lane => lane.belt_id === belt.id).map(lane => lane.lane);
        return lanes.length === 0 || belt.flow_direction === undefined ? [] : [{ belt_id: belt.id, flow_direction: belt.flow_direction, lanes }];
    });
}

/** Throws a FlowAcrossCopySpacingError where a belt states a flow direction across the copy spacing (`flowsAcrossCopySpacing`) */
export function assertFlowAlongCopySpacing(config: Config): void {
    const across = flowsAcrossCopySpacing(config);
    if (across.length > 0) {
        throw new FlowAcrossCopySpacingError(across, config.setpoint.copy_offset!);
    }
}
