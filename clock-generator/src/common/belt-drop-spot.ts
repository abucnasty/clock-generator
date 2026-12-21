/**
 * Of an inserter that drops on a belt: the lane and the tiles along the belt (see InserterConfig). A spot with no lane is
 * an either-lane drop: the drops may land on either lane of the belt, which lists their item on lane 1.
 */
export interface BeltDropSpot {
    lane?: 1 | 2;
    position: number;
}

/** The lane of a drop spot: its `lane`, else lane 1, where an either-lane belt lists its item (schema.ts) */
export function dropSpotLaneOf(drop: { lane?: 1 | 2 }): 1 | 2 {
    return drop.lane ?? 1;
}
