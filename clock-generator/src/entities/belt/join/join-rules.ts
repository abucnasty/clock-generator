import type { BeltLane } from "../../../config/output-belt";
import type { DropTile } from "../../../config/drop-tile";

/**
 * The numbers of the per-tick model of belt lines at a join (join-model.ts), each with where it is measured. Positions and
 * lengths are in 1/256 tile; a position is the distance to the downstream end of the stack's line, as the game gives it.
 * The model is of turbo belts with stacks of 4: the recordings of the belt join family are of that belt only
 * (tests/game/mechanics/belt-join/, "the family" below, which names its copies).
 */

/** How far a turbo belt moves a stack in a tick: 0.125 tile. Every moving stack of every copy of the family. */
export const STEP = 32;

/** How close a stack comes to the stack ahead of it on its lane: a quarter tile. Every closed-up stack of the family. */
export const GAP = 64;

/**
 * An end loader takes a stack in the tick its new position on the loader's line would be below this. The copy
 * `curve-loader` of the family (its loader's rows).
 */
export const LOADER_TAKE_POSITION = 32;

/** Which side of the receiving belt a sender lane comes onto it from */
export type SideLoadLane = "downstream" | "upstream";

/** The entity of the receiving lane that a side load goes onto */
export type ReceivingEntity = "belt" | "underground-exit" | "underground-entrance";

/**
 * The side-load point S on the receiving line: the head of a sender lane lands at S - STEP + p, p its position before the
 * tick, when nothing of the receiving lane is in the way. Measured on the empty copies of the family: onto a straight belt
 * 67 from the downstream side and 188 from the upstream side (`belt-free-1`, `belt-free-2`), onto an underground exit 67
 * from the downstream side (`exit-free-1`, `exit-free-2`), onto an underground entrance 60 from the upstream side
 * (`entrance-free-1`, `entrance-free-2`). The boundary copies: a stack of the receiving lane at S goes first, one behind
 * it yields (`belt-downstream-at-point`, `boundary-belt-68`, `belt-upstream-at-point`, `boundary-belt-189`,
 * `boundary-exit-67`). The hood shuts the other lane onto an exit or an entrance: null.
 */
export const SIDE_LOAD_POINT: Record<ReceivingEntity, Record<SideLoadLane, number | null>> = {
    "belt": { downstream: 67, upstream: 188 },
    "underground-exit": { downstream: 67, upstream: null },
    "underground-entrance": { downstream: null, upstream: 60 },
};

/** The middle of a tile, as the distance to its downstream end: the drop spot of an inserter beside a straight belt */
export const TILE_MIDDLE = 128;

/**
 * How far past the tile's middle an inserter in line with the belt puts its stacks down: on the far side from the inserter,
 * 51/256 tile (its drop position is 1.2 tiles from its centre). Measured on the underground ends of LITHIUM_PLATE_80_SILO_CHEST:
 * a hand onto an entrance from downstream lands at 179 - STEP and onto an exit from upstream at 77 - STEP, from the end's downstream
 * edge. On a straight belt (`stack-1` to `stack-4` of tests/game/mechanics/belt-drop-timing, `back-*-empty` and `front-*-empty`) the
 * first stack of a hand from upstream lands at 77 - STEP and from downstream at 179 - STEP, from the downstream end of the tile's lane.
 */
export const IN_LINE_DROP_OFFSET = 51;

/**
 * Where an inserter puts its stacks down on a belt curve, as the distance to the downstream end of the curve's lane: the middle of the
 * lane, 53 of the inner lane's 106 and 147 of the outer lane's 295. Which lane it is decides, not the side the inserter stands on.
 * Recorded in `bends-turbo` (inner lane, as `bend-right-beside-empty-late`) and `lanes-turbo` (outer lane, as
 * `bend-right-over-empty-late`) of tests/game/mechanics/belt-drop-timing: the first stack of a hand lands at the spot - STEP. lane.ts
 * there counts from the start of the lane, so the outer lane's spot is 148 there.
 */
export const CURVE_INNER_DROP_SPOT = 53;
export const CURVE_OUTER_DROP_SPOT = 147;

/**
 * Where an inserter puts its stacks down on its drop tile, on lane `lane`, as the distance to the downstream end of the tile's lane.
 * On a curve, the left lane of a left curve and the right lane of a right curve are the inner lanes. On a straight belt in line with
 * the inserter, IN_LINE_DROP_OFFSET past the middle, on the far side from the inserter.
 *
 * On an underground end, as the distance to the end's downstream edge. An underground
 * end carries stacks on its own half only: an entrance on the upstream half (128 to 256), an exit on the downstream half (0 to
 * 128). A drop spot past that half is held at its edge: an inserter upstream of an entrance puts them down at the middle (the
 * side belt of the lithium plate build's furnaces 7 and 8 lands at 128 - STEP, in the game as in the model's side belt).
 * An inserter beside an exit or downstream of it puts them down at 127, one unit inside the exit's half: recorded, the
 * stacks land at 127 - STEP.
 */
export function dropSpotOn(tile: DropTile, lane: BeltLane): number {
    if ("curve" in tile) return tile.curve === lane ? CURVE_INNER_DROP_SPOT : CURVE_OUTER_DROP_SPOT;
    if ("belt" in tile) return tile.inserter === "upstream" ? TILE_MIDDLE - IN_LINE_DROP_OFFSET : TILE_MIDDLE + IN_LINE_DROP_OFFSET;
    const spot = tile.inserter === "beside" ? TILE_MIDDLE
        : tile.inserter === "upstream" ? TILE_MIDDLE - IN_LINE_DROP_OFFSET : TILE_MIDDLE + IN_LINE_DROP_OFFSET;
    return tile.underground === "entrance" ? Math.max(spot, TILE_MIDDLE) : Math.min(spot, TILE_MIDDLE - 1);
}

/**
 * The game's line lengths (LuaTransportLine.line_length) of the entities of the family, as its probe logs them: a straight
 * belt, an underground end, a tunnel a tile, the outer and the inner lane of a turned belt, a loader, and a splitter's
 * input and output lines. Every kept copy's recording holds its lines' lengths, and its offline replay checks them.
 */
export const STRAIGHT_LINE_LENGTH = 256;
export const UNDERGROUND_END_LINE_LENGTH = 128;
export const TUNNEL_LINE_LENGTH_A_TILE = 256;
export const CURVE_OUTER_LINE_LENGTH = 295;
export const CURVE_INNER_LINE_LENGTH = 106;
export const LOADER_LINE_LENGTH = 128;
export const SPLITTER_INPUT_LINE_LENGTH = 179;
export const SPLITTER_OUTPUT_LINE_LENGTH = 128;

/**
 * A lane crosses a splitter in one tile: a stack that leaves the end of an input line of length L comes onto the output
 * line at SPLITTER_LANE_LENGTH - L less the rest of its step (77 - 14 = 63 from 18). The copies `splitter-cross-lane-1`
 * and `splitter-cross-lane-2` of the family.
 */
export const SPLITTER_LANE_LENGTH = 256;
