import type { BlueprintEntityRead } from './blueprint-entities';
import type { BeltPickupLayout } from '../common/belt-pickup-layout';
import { runsWithoutBendLimits } from '../entities/inserter/metadata/inserter-spec';
import { BeltPiece, BuildWorld, PlacedEntity, Point, PrototypeVector, Tile, kindOfType, prototypeVectorOf, tileOf } from './world';

export type Basis = "game" | "blueprint" | "unread" | "default";


/** A value with its basis */
export type Based<T> = { value: T; basis: Basis };


/** A vector as the game data writes it: a pair, or an object with x and y */
export type DataVector = PrototypeVector;


/** What the geometry needs of one prototype, with the game's property names */
export type GeometryRow = {
    type: string;
    /** An inserter's pickup and drop vectors, facing north */
    pickup_position?: DataVector;
    insert_position?: DataVector;
    /** Where a drill or a recycler places what it makes, facing north */
    vector_to_place_result?: DataVector;
    /** An entity's collision box, facing north: [top-left, bottom-right] */
    collision_box?: readonly [DataVector, DataVector];
    /** A belt piece's speed in tiles per tick */
    speed?: number;
    supply_area_distance?: number;
    quality_affects_supply_area_distance?: boolean;
};


/** The prototype rows by entity name */
export type GeometryData = Readonly<Record<string, GeometryRow>>;


export type TargetKind = "machine" | "belt" | "chest";


/** The corners of a vehicle's box in the blueprint's frame, in the order top-left, top-right, bottom-right, bottom-left before the turn */
export type Corners = [Point, Point, Point, Point];


/** A car (a tank is a car) or a cargo wagon of the blueprint, reached by an inserter or not */
export type VehicleBox = { entity_number: number; name: string; box: Corners | null };


/** The entity at one end of an inserter */
export type EndEntity = { entity_number: number; name: string; target: TargetKind; vehicle: boolean };


/** An inserter's pickup and drop points and what stands there */
export type InserterEnds = {
    inserter: number;
    pickup: Point;
    drop: Point;
    /** The resolved pickup and drop targets, or null when an end cannot be resolved */
    source: EndEntity | null;
    sink: EndEntity | null;
    /** Every candidate on the end's tile, by entity number, including any resolved target */
    source_candidates: number[];
    sink_candidates: number[];
    basis: Basis;
};


/** Why a belt pickup is not supported, in the order the checks run */
export type PickupProblem = "bend" | "splitter" | "unsupported" | "inline";


/** An inserter that takes from a belt piece */
export type BeltPickup = {
    inserter: number;
    piece: number;
    near_lane: Based<1 | 2 | null>;
    pickup_length: Based<0.5 | 1 | null>;
    pickup_layout: Based<BeltPickupLayout | null>;
    problem: Based<PickupProblem | null>;
    /** "side-loaded" where another belt side-loads onto the pickup tile; read only for a pickup with no problem */
    supply_problem: Based<"side-loaded" | null>;
};


/** An inserter that drops onto a belt piece */
export type BeltDrop = {
    inserter: number;
    piece: number;
    /** The transport line the drop lands on: 1 or 2 on a belt or an underground end, 1 to 4 on a splitter's input halves; null elsewhere */
    line: Based<number | null>;
    belt_direction: Based<number>;
    /** The belt tiles from the drop tile to the belt its stream side-loads onto, where that belt is fed from behind */
    side_load_tiles: Based<number | null>;
};


/** Where something puts items on a belt: the piece, its lane, null where that is not known, and whether they come from a stocked infinity chest */
export type Landing = { piece: number; line: number | null; from_stock: boolean };


export type LaneEnd = "dead_end" | "infinite" | "unknown";

export type Sharing = "shared" | "per_copy";


/** A piece of a line that an inserter takes from */
export type LinePickupPiece = {
    piece: number;
    /** The end of lane 1 and lane 2, followed downstream from the piece */
    lane_ends: [Based<LaneEnd>, Based<LaneEnd>];
    /** The way the items move at the piece where the line does not turn after it; false where it turns */
    pickup_way: Based<number | false>;
};


/** A physical belt line: pieces joined by the belt graph and underground pairs; a splitter is a line alone */
export type BeltLine = {
    /** The entity number of its first piece in the blueprint's order */
    first: number;
    /** Its pieces, by entity number */
    pieces: number[];
    /** The transport belt name of the line: of its first piece, or of its slowest one where an inserter takes in front of its last tile */
    belt_type: Based<string>;
    /** The pieces inserters take from, by entity number */
    pickups: LinePickupPiece[];
    /** The way the items pass the copies, for a line with pickups; null where the rule gives none; absent without pickups */
    flow_direction: Based<number | null> | null;
    /** Lane 1 and lane 2 */
    sharing: [Based<Sharing>, Based<Sharing>];
};


export type GeometryProblemCode = "no-vectors" | "bad-direction" | "no-box" | "bad-orientation";

export type GeometryProblem = { code: GeometryProblemCode; entity_number: number; name: string };


export type BuildGeometry = {
    /** By inserter entity number */
    ends: InserterEnds[];
    /** By inserter entity number */
    pickups: BeltPickup[];
    /** By inserter entity number */
    drops: BeltDrop[];
    /** Where anything puts items on a belt: the drops, drills, recyclers and loaders, and in a section those of the whole paste */
    landings: Landing[];
    /** By first piece */
    lines: BeltLine[];
    copy_offset: Based<Point | null>;
    /** By entity number */
    vehicles: VehicleBox[];
    /** By entity number, then code */
    problems: GeometryProblem[];
};


// ---------------------------------------------------------------- directions and small helpers

const RUN: Record<number, Point> = { 0: { x: 0, y: -1 }, 4: { x: 1, y: 0 }, 8: { x: 0, y: 1 }, 12: { x: -1, y: 0 } };

export const CARDINAL = [0, 4, 8, 12];

export const byNumber = (a: number, b: number) => a - b;

export const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** The game keeps positions on a grid of 1/256 tile */
const GRID = 256;

export const onGrid = (value: number) => Math.round(value * GRID) / GRID + 0;


// ---------------------------------------------------------------- line lengths

/** The calibrated arcs of a right bend (lane 1 the outer one), and the line lengths of the other pieces */
const OUTER_ARC = 295 / 256;

const INNER_ARC = 106 / 256;

const SPLITTER_INPUT_LINE = 179 / 256;

const HALF_TILE = 0.5;


/**
 * The length of transport line 1 or 2 of a belt piece: a straight belt 1; a curve's outer line 295/256 and its inner
 * line 106/256 (line 1 is the outer one on a right curve, line 2 on a left curve); an underground end 0.5; a splitter's
 * input lines 179/256; a loader 0.5. Null for an entity that is not a belt piece of these kinds.
 */
export function lineLengthOf(world: BuildWorld, entity_number: number, line: 1 | 2): number | null {
    const piece = world.piece(entity_number);
    if (piece === undefined || (line !== 1 && line !== 2)) return null;
    switch (piece.kind) {
        case "belt":
            if (piece.shape === "left" || piece.shape === "right") return (piece.shape === "right") === (line === 1) ? OUTER_ARC : INNER_ARC;
            return 1;
        case "underground":
            return HALF_TILE;
        case "splitter":
            return SPLITTER_INPUT_LINE;
        case "loader":
            return HALF_TILE;
        default:
            return null;
    }
}


// ---------------------------------------------------------------- the pickup rules

export type Arm = { name: string; quality: string; position: Point; direction: number; mirror: boolean };


const offsetOf = (arm: Arm, piece: PlacedEntity) => ({ dx: arm.position.x - piece.position.x, dy: arm.position.y - piece.position.y });


export function bendLayout(world: BuildWorld, arm: Arm, piece: BeltPiece): BeltPickupLayout | null {
    if (piece.kind !== "belt" || (piece.shape !== "right" && piece.shape !== "left") || piece.name !== "turbo-transport-belt") return null;
    const run = RUN[piece.direction];
    const facing = RUN[arm.direction];
    const placed = world.entity(piece.entity_number);
    if (!run || !facing || !placed) return null;
    const { dx, dy } = offsetOf(arm, placed);
    // it faces the bend from the tile beside it, or from the next one for the long-handed inserter
    if (![1, 2].some(tiles => Math.abs(dx + tiles * facing.x) <= 0.01 && Math.abs(dy + tiles * facing.y) <= 0.01)) return null;
    const along = facing.x * run.x + facing.y * run.y;
    // the pickup without the limits of a bend is read wherever the belt goes on
    if (along === 1 && piece.shape === "right"
        && runsWithoutBendLimits({ prototype: arm.name, quality: arm.quality, layout: "bend-right-upstream", mirrored: arm.mirror })) return "bend-right-upstream";
    if (world.inputsOf(piece).length !== 1 || arm.direction === incomingOf(piece)) return null;
    const exits = world.lineAfter(piece);
    if (along === -1) return exits.length === 0 ? `bend-${piece.shape}-terminal` : null;
    if (exits.length !== 1 || exits[0].kind !== "belt" || exits[0].shape !== "straight" || exits[0].direction !== piece.direction) return null;
    return along === 1 ? `bend-${piece.shape}-upstream` : `bend-${piece.shape}-open-side`;
}


/** Whether the belt ends at a straight belt piece. The belt graph holds no one-tile loader, so it is looked for on the next tile */
function endsAt(world: BuildWorld, piece: BeltPiece): boolean {
    const { x, y } = world.entity(piece.entity_number)!.tiles[0];
    const run = RUN[piece.direction];
    return world.lineAfter(piece).length === 0 && world.entityAt({ x: x + run.x, y: y + run.y })?.prototype !== "loader-1x1";
}


/**
 * The lane the inserter takes from first: the nearer lane beside the piece, or the one mirroring picks in line at an
 * underground end or in front of the last tile of a straight belt
 */
export function nearLane(world: BuildWorld, arm: Arm, piece: BeltPiece): 1 | 2 | null {
    if (!(piece.kind === "underground" || (piece.kind === "belt" && piece.shape === "straight"))) return null;
    const run = RUN[piece.direction];
    const placed = world.entity(piece.entity_number);
    if (!run || !placed) return null;
    const { dx, dy } = offsetOf(arm, placed);
    // how far the inserter is to the left of the piece: left of (x, y) is (y, -x)
    const left = dx * run.y - dy * run.x;
    if (left > 0.25) return 1;
    if (left < -0.25) return 2;
    const along = dx * run.x + dy * run.y;
    const facing = RUN[arm.direction];
    if (!facing || Math.abs(left) >= 0.01) return null;
    // in line downstream of an underground end or of the last tile of a belt, facing back into it
    if (along > 0.25 && facing.x === -run.x && facing.y === -run.y && (piece.kind === "underground" || endsAt(world, piece))) return arm.mirror ? 2 : 1;
    // in line upstream of an exit, reaching across its hood
    if (piece.end === "output" && along < -0.25 && facing.x === run.x && facing.y === run.y) return arm.mirror ? 2 : 1;
    return null;
}


export function pickupLength(world: BuildWorld, piece: BeltPiece, near: 1 | 2 | null): 0.5 | 1 | null {
    if (near === null) return null;
    const length = lineLengthOf(world, piece.entity_number, 1);
    return length === 0.5 || length === 1 ? length : null;
}


export function pickupLayout(world: BuildWorld, arm: Arm, piece: BeltPiece, near: 1 | 2 | null): BeltPickupLayout | null {
    if (near === null) return null;
    const run = RUN[piece.direction];
    const { dx, dy } = offsetOf(arm, world.entity(piece.entity_number)!);
    const side = Math.abs(dx * run.y - dy * run.x) > 0.25;
    if (piece.kind === "belt") return side ? "side-straight" : "front-straight-end";
    const endpoint = piece.end === "input" ? "entrance" : "exit";
    if (!side && dx * run.x + dy * run.y < -0.25) return "over-hood-exit";
    if (side) return endpoint === "entrance" ? "side-entrance" : "side-exit";
    return endpoint === "entrance" ? "front-entrance" : "front-exit";
}


export function pickupProblem(piece: BeltPiece | undefined, near: 1 | 2 | null, length: 0.5 | 1 | null): PickupProblem | null {
    if (piece && piece.kind === "belt" && piece.shape !== "straight" && near === null) return "bend";
    if (piece && piece.kind === "splitter") return "splitter";
    if (!piece || (piece.kind !== "belt" && piece.kind !== "underground")) return "unsupported";
    if (near === null) return "inline";
    if (length === null) return "unsupported";
    return null;
}


/** "side-loaded" where a piece other than the pickup piece's own input feeds it */
export function supplyProblem(world: BuildWorld, piece: BeltPiece): "side-loaded" | null {
    if (piece.kind !== "belt" && piece.kind !== "underground") return null;
    const incoming = incomingOf(piece);
    return world.inputsOf(piece).some((input) => input.direction !== incoming) ? "side-loaded" : null;
}


/**
 * The pickup cases the game was read in, by layout or refusal and mirroring (both mirrorings of each): the eight
 * layouts, a bend, a splitter, in line, and a side-loaded tile. A refusal as `unsupported` (a loader and the like) was
 * not read.
 */
export const READ_PICKUP_CASES: readonly string[] = [
    "side-straight", "side-entrance", "side-exit", "front-entrance", "front-exit", "over-hood-exit", "front-straight-end",
    "bend-right-upstream", "bend", "splitter", "inline",
];


// ---------------------------------------------------------------- ends and vehicles

export const VEHICLE_TYPES = ["car", "cargo-wagon"];

/** The tile a point is in, shrunk by this much on each side, is what a box must overlap to stand there */
const TILE_MARGIN = 0.01;


/** The sine and cosine of a turn by `orientation` (0 to 1, clockwise from north), exact at the quarter turns */
function turnOf(orientation: number): { c: number; s: number } {
    const quarters = orientation * 4;
    if (Number.isInteger(quarters)) {
        const q = ((quarters % 4) + 4) % 4;
        return [{ c: 1, s: 0 }, { c: 0, s: 1 }, { c: -1, s: 0 }, { c: 0, s: -1 }][q];
    }
    const a = 2 * Math.PI * orientation;
    return { c: Math.cos(a), s: Math.sin(a) };
}


export function collisionBox(position: Point, box: GeometryRow["collision_box"], orientation: number): Corners | null {
    const a = box ? prototypeVectorOf(box[0]) : null;
    const b = box ? prototypeVectorOf(box[1]) : null;
    if (!a || !b || !isNumber(orientation)) return null;
    const { c, s } = turnOf(orientation);
    const { x: px, y: py } = position;
    const at = (x: number, y: number): Point => ({ x: px + x * c - y * s + 0, y: py + x * s + y * c + 0 });
    return [at(a.x, a.y), at(b.x, a.y), at(b.x, b.y), at(a.x, b.y)];
}


/** The corners are clockwise in blueprint coordinates, so the point must be on or inside every edge. */
export function containsPoint(box: Corners, point: Point): boolean {
    return box.every((corner, i) => {
        const next = box[(i + 1) % box.length];
        return (next.x - corner.x) * (point.y - corner.y) - (next.y - corner.y) * (point.x - corner.x) >= 0;
    });
}


/** Whether a convex polygon overlaps a tile shrunk by the margin: a separating axis test */
export function overlapsTile(polygon: readonly Point[], tile: Tile): boolean {
    const x0 = tile.x + TILE_MARGIN, y0 = tile.y + TILE_MARGIN, x1 = tile.x + 1 - TILE_MARGIN, y1 = tile.y + 1 - TILE_MARGIN;
    const square: Point[] = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
    for (const shape of [polygon, square]) {
        for (let i = 0; i < shape.length; i += 1) {
            const p = shape[i], q = shape[(i + 1) % shape.length];
            const nx = q.y - p.y, ny = p.x - q.x;
            const along = (points: readonly Point[]) => points.map((pt) => nx * pt.x + ny * pt.y);
            const pa = along(polygon), pb = along(square);
            if (Math.max(...pa) <= Math.min(...pb) || Math.max(...pb) <= Math.min(...pa)) return false;
        }
    }
    return true;
}


export function targetOf(prototype: string | null): TargetKind | null {
    if (prototype === null) return null;
    const kind = kindOfType(prototype);
    return kind === "none" ? null : kind;
}


/** A vehicle end's case was read only with the vehicle turned a whole quarter */
export const quarterTurned = (entity: BlueprintEntityRead | undefined) => Number.isInteger((entity?.orientation ?? 0) * 4);


// ---------------------------------------------------------------- drops

type DropCase = { piece: BeltPiece; across: number; along: number; mirrored: boolean };


/** Where the arm stands from the tile it drops on, in the piece's frame: along its way and to its left, in whole tiles */
export function dropCase(arm: Arm, piece: BeltPiece, drop: Point): DropCase {
    const run = RUN[piece.direction];
    const tile = tileOf(drop);
    const dx = Math.round(arm.position.x - (tile.x + 0.5));
    const dy = Math.round(arm.position.y - (tile.y + 0.5));
    return { piece, along: dx * run.x + dy * run.y, across: dx * run.y - dy * run.x, mirrored: arm.mirror };
}


/**
 * Whether the game was read on this drop: the cases of the drop-lane cells (all four facings each). An underground end
 * from either side unmirrored, an entrance in line from behind and an exit in line from in front (mirrored or not); a
 * curve from behind and from the side away from its feeder, unmirrored; a splitter half from its outer side or from
 * behind, unmirrored. A straight belt: from either side, or in line unmirrored.
 */
export function dropRead(c: DropCase): boolean {
    const { piece, along, across, mirrored } = c;
    const side = along === 0 && Math.abs(across) === 1;
    if (piece.kind === "underground") {
        if (side) return !mirrored;
        return across === 0 && (piece.end === "input" ? along === -1 : along === 1);
    }
    if (piece.kind === "belt" && (piece.shape === "left" || piece.shape === "right")) {
        if (mirrored) return false;
        // the feeder of a right curve is on its right, so the side away from it is the left (across +1)
        const away = piece.shape === "right" ? 1 : -1;
        return (along === -1 && across === 0) || (along === 0 && across === away);
    }
    if (piece.kind === "belt") return side || (across === 0 && Math.abs(along) === 1 && !mirrored);
    return false;
}


/** The splitter's line a drop lands on: the line of the drop's side on the half it falls on (1, 2 left half; 3, 4 right half) */
export function splitterLine(piece: BeltPiece, drop: Point, mirrored: boolean): number | null {
    const run = RUN[piece.direction];
    if (!run || !piece.splitter) return null;
    const dx = drop.x - (Math.floor(drop.x) + 0.5);
    const dy = drop.y - (Math.floor(drop.y) + 0.5);
    const left = dx * run.y - dy * run.x;
    const side = Math.abs(left) < 1 / GRID ? (mirrored ? 1 : 2) : left > 0 ? 1 : 2;
    const tile = tileOf(drop);
    const on = (t: Tile) => t.x === tile.x && t.y === tile.y;
    if (on(piece.splitter.left)) return side;
    if (on(piece.splitter.right)) return side + 2;
    return null;
}


/** A splitter drop was read unmirrored from a half's outer side and from behind each half */
export function splitterDropRead(c: DropCase, line: number | null): boolean {
    if (c.mirrored || line === null) return false;
    const on_left = line <= 2;
    return (c.along === -1 && c.across === 0) || (c.along === 0 && c.across === (on_left ? 1 : -1));
}


export const beltPiece = (p: BeltPiece | undefined): p is BeltPiece => p !== undefined && (p.kind === "belt" || p.kind === "underground");


function hasThroughStream(world: BuildWorld, piece: BeltPiece): boolean {
    if (piece.kind === "underground" && piece.end === "output") return piece.partner !== null;
    return world.inputsOf(piece).some((input) => input.direction === piece.direction);
}


/** The tiles a step from a piece to the next takes: an underground pair counts the tiles between its ends */
export function stepTiles(world: BuildWorld, from: BeltPiece, to: BeltPiece): number {
    const a = world.entity(from.entity_number)!.position, b = world.entity(to.entity_number)!.position;
    return Math.floor(Math.abs(b.x - a.x) + Math.abs(b.y - a.y) + 0.5);
}


/** The next piece downstream, through an underground pair; null where there is not exactly one */
function nextPiece(world: BuildWorld, piece: BeltPiece): BeltPiece | null {
    if (piece.kind === "underground" && piece.end === "input") return piece.partner === null ? null : world.piece(piece.partner) ?? null;
    const outputs = world.lineAfter(piece);
    return outputs.length === 1 ? outputs[0] : null;
}


/** The one lane of a belt that goes on where the belt runs from the side into an underground entrance with no other input */
type HoodLoad = { passing: 1 | 2; landing: 1 | 2 };


/**
 * The hood holds one lane of `from` back; the other one lands on a lane of `entrance`. Null for any other way on, and where
 * something else brings items to the entrance: another belt, or a drop (`dropped_onto`, the pieces that something drops onto)
 */
export function hoodLoadOf(world: BuildWorld, from: BeltPiece, entrance: BeltPiece, dropped_onto: ReadonlySet<number> = new Set()): HoodLoad | null {
    const load = from.side_loads.length === 1 ? from.side_loads[0] : undefined;
    if (load?.receiver !== entrance.entity_number || load.mark !== null || load.passing.length !== 1
        || entrance.kind !== "underground" || entrance.end !== "input" || hasOtherInput(world, entrance, from)
        || dropped_onto.has(entrance.entity_number)) return null;
    return { passing: load.passing[0], landing: load.lane };
}


/**
 * A piece's place on the path of its line, for each lane of the path's first piece: the midpoint of the piece in tiles from
 * the head, null for a lane that a hood held back before this piece, and the lane of this piece that it is on. A lane held
 * back has the lane that is left over, which is empty.
 */
export type PlaceOnPath = { midpoints: [number | null, number | null]; lanes: [1 | 2, 1 | 2] };


/**
 * The place of each piece of a line on its one belt path, which may run from the side into an underground entrance; null
 * where there is no one path. Behind a hood the items may lie on the lane of the other number. The belt's row names one
 * item for each number, so such a path counts only where both lanes hold the `same_item`. Nor does it count where one of
 * the `landings` fills the lane that the hood left empty.
 */
export function pickupPathOf(world: BuildWorld, line: BeltLine, { same_item = true, landings = [] }: { same_item?: boolean; landings?: readonly Landing[] } = {}): Map<number, PlaceOnPath> | null {
    const places = placesOnPath(world, line.pieces, { hood_drops: new Set(landings.map(({ piece }) => piece)) });
    if (places === null) return null;
    if (!same_item && line.pickups.some(({ piece }) => places.get(piece)!.lanes[0] !== 1)) return null;
    const refilled = landings.some(landing => {
        const place = places.get(landing.piece);
        return place !== undefined && place.midpoints.some((midpoint, index) => midpoint === null && (landing.line === null || landing.line === place.lanes[index]));
    });
    return refilled ? null : places;
}


/**
 * The end of each lane of a pickup's line, by the lane's number at the head of the path. The lane that a hood held back
 * before the pickup says nothing of the pickup's own piece: null.
 */
export function laneEndsAtHeadOf(pickup: LinePickupPiece, place: PlaceOnPath | undefined): [Based<LaneEnd> | null, Based<LaneEnd> | null] {
    if (place === undefined) return pickup.lane_ends;
    const endOf = (index: 0 | 1) => place.midpoints[index] === null ? null : pickup.lane_ends[place.lanes[index] - 1];
    return [endOf(0), endOf(1)];
}


/** The number that a lane of a pickup's piece has at the head of the path */
export function laneAtHeadOf(place: PlaceOnPath | undefined, lane: 1 | 2 | null): 1 | 2 | null {
    return place === undefined || lane === null ? lane : place.lanes[0] === lane ? 1 : 2;
}


/** A pickup's path position for each configured lane, whose number is its lane at the head of the path: none for a lane that ends before it, and undefined where every lane does */
export function pathPositionsOf(place: PlaceOnPath, configured: readonly (1 | 2)[]): Record<string, number> | undefined {
    const positions = configured.flatMap((lane, index) => {
        const midpoint = place.midpoints[lane - 1];
        return midpoint === null ? [] : [[index + 1, midpoint] as const];
    });
    return positions.length === 0 ? undefined : Object.fromEntries(positions);
}


/** The lane midpoints along a single belt path, optionally allowing it to end in a side load. */
export function beltPathOf(
    world: BuildWorld,
    piece_numbers: readonly number[],
    options: { allow_tail_side_load?: boolean; reject_splitter_output?: boolean } = {},
): Map<number, [number, number]> | null {
    const places = placesOnPath(world, piece_numbers, options);
    // without `hood_drops` no side load is followed, so no lane is held back
    return places && new Map([...places].map(([piece, { midpoints }]) => [piece, midpoints as [number, number]]));
}


/** The places on the one path of the pieces. With `hood_drops`, the pieces that something drops onto, the path may run from the side into an entrance */
function placesOnPath(
    world: BuildWorld,
    piece_numbers: readonly number[],
    { allow_tail_side_load = false, reject_splitter_output = false, hood_drops }: { allow_tail_side_load?: boolean; reject_splitter_output?: boolean; hood_drops?: ReadonlySet<number> },
): Map<number, PlaceOnPath> | null {
    const members = new Set(piece_numbers);
    const heads: BeltPiece[] = [];
    const followed = (from: BeltPiece, to: BeltPiece) => hood_drops === undefined ? null : hoodLoadOf(world, from, to, hood_drops);
    for (const number of members) {
        const piece = world.piece(number);
        if (!piece || piece.kind === "splitter") return null;
        const feeders = world.inputsOf(piece);
        const tunnel = piece.kind === "underground" && piece.end === "output" ? piece.partner : null;
        const inputs = feeders.length + Number(tunnel !== null);
        const outputs = world.lineAfter(piece);
        if (inputs > 1 || outputs.length > 1
            || (!beltPiece(piece) && inputs > 0 && outputs.length > 0)
            || (tunnel !== null && !members.has(tunnel))
            || feeders.some(feeder => !members.has(feeder.entity_number) || (followed(feeder, piece) === null
                && (feeder.direction !== incomingOf(piece) || feeder.side_loads.some(load => load.receiver === number))))
            || (reject_splitter_output && outputs.some(out => out.kind === "splitter"))) return null;
        if (piece.side_loads.length > 0 && !(outputs[0] && members.has(outputs[0].entity_number) && followed(piece, outputs[0]))) {
            const load = piece.side_loads[0];
            const receiver = outputs[0];
            if (!allow_tail_side_load || piece.side_loads.length !== 1 || load.mark !== null
                || receiver?.entity_number !== load.receiver || receiver.kind === "splitter" || members.has(load.receiver)) return null;
        }
        if (inputs === 0) heads.push(piece);
    }
    if (heads.length !== 1) return null;

    const places = new Map<number, PlaceOnPath>();
    let distances: [number | null, number | null] = [0, 0];
    let lanes: [1 | 2, 1 | 2] = [1, 2];
    let piece: BeltPiece | null = heads[0];
    while (piece !== null && members.has(piece.entity_number) && !places.has(piece.entity_number)) {
        const number = piece.entity_number;
        const length1 = lineLengthOf(world, number, lanes[0]);
        const length2 = lineLengthOf(world, number, lanes[1]);
        if (length1 === null || length2 === null) return null;
        const [start1, start2] = distances;
        places.set(number, { midpoints: [start1 === null ? null : start1 + length1 / 2, start2 === null ? null : start2 + length2 / 2], lanes });
        const next = nextPiece(world, piece);
        const tunnel = piece.kind === "underground" && piece.end === "input" && next !== null ? stepTiles(world, piece, next) : 0;
        distances = [start1 === null ? null : start1 + length1 + tunnel, start2 === null ? null : start2 + length2 + tunnel];
        const hood = next === null ? null : followed(piece, next);
        if (hood !== null) {
            const { passing, landing } = hood;
            const other = (3 - landing) as 1 | 2;
            distances = [lanes[0] === passing ? distances[0] : null, lanes[1] === passing ? distances[1] : null];
            lanes = lanes[0] === passing ? [landing, other] : [other, landing];
        }
        piece = next;
    }
    return (piece === null || !members.has(piece.entity_number)) && places.size === members.size ? places : null;
}


/** Inserters whose places collide when this line is laid out as a straight row. */
export function foldedLaneTiesOf(world: BuildWorld, line: BeltLine, pickups: readonly BeltPickup[], offset: Point | null): number[] {
    const places = pickups.map(pickup => ({ ...pickup, at: world.entity(pickup.inserter)!.position }));
    if (places.length < 2) return [];
    const spread = (axis: "x" | "y") => Math.max(...places.map(p => p.at[axis])) - Math.min(...places.map(p => p.at[axis]));
    const flow = line.flow_direction?.value;
    const axis = flow != null ? (flow % 8 === 0 ? "y" : "x")
        : offset !== null && (offset.x !== 0 || offset.y !== 0) ? (Math.abs(offset.y) > Math.abs(offset.x) ? "y" : "x")
            : spread("y") > spread("x") ? "y" : "x";
    return places.filter(p => places.some(other => other.piece !== p.piece && Math.abs(other.at[axis] - p.at[axis]) <= 1e-6))
        .map(p => p.inserter);
}


/** The tiles from a drop piece to the side load its stream waits at (a belt fed from behind), and whether the side load's case was read */
export function sideLoadTiles(world: BuildWorld, drop: BeltPiece): { tiles: number | null; read: boolean } {
    let piece: BeltPiece | undefined = drop;
    let tiles = 0;
    const seen = new Set<number>();
    while (beltPiece(piece) && !seen.has(piece.entity_number)) {
        seen.add(piece.entity_number);
        const next = nextPiece(world, piece);
        if (!beltPiece(next ?? undefined)) return { tiles: null, read: true };
        tiles += piece.kind === "underground" && piece.end === "input" ? stepTiles(world, piece, next!) : 1;
        if (next!.direction !== piece.direction && hasThroughStream(world, next!)) {
            const load = piece.side_loads.find((s) => s.receiver === next!.entity_number);
            return { tiles, read: !load || load.mark === null };
        }
        piece = next!;
    }
    return { tiles: null, read: true };
}


// ---------------------------------------------------------------- lane ends and the way

export function incomingOf(piece: BeltPiece): number {
    if (piece.shape === "right") return (piece.direction + 12) % 16;
    if (piece.shape === "left") return (piece.direction + 4) % 16;
    return piece.direction;
}


/** Whether a piece has an input other than `from` (an exit's tunnel is not among its inputs) */
const hasOtherInput = (world: BuildWorld, piece: BeltPiece, from: BeltPiece | null) =>
    world.inputsOf(piece).some((input) => input.entity_number !== from?.entity_number);


type EndCase = { ends: [LaneEnd, LaneEnd]; bases: [Basis, Basis] };

const both = (end: LaneEnd, basis: Basis): EndCase => ({ ends: [end, end], bases: [basis, basis] });


/** Whether a loader at the end of a line removes every item it takes: see `laneEnds` */
export function loaderVoids(world: BuildWorld, read: ReadonlyMap<number, BlueprintEntityRead>, data: GeometryData, loader: BeltPiece, before: BeltPiece): boolean {
    if (loader.end !== "input" || !loader.loader || loader.loader.chest === null) return false;
    const chest = world.entity(loader.loader.chest);
    const settings = read.get(loader.loader.chest)?.infinity;
    if (!chest || chest.prototype !== "infinity-container" || !settings || !settings.remove_unfiltered_items || settings.filters.length > 0) return false;
    if ((read.get(loader.entity_number)?.filters.length ?? 0) > 0) return false;
    const speed = (n: string) => data[n]?.speed;
    const a = speed(loader.name), b = speed(before.name);
    return isNumber(a) && isNumber(b) && a >= b;
}


/**
 * The end of each lane of the line a pickup piece belongs to, followed downstream over the whole blueprint. A lane that
 * stops at the blueprint's edge or at an unpaired underground entrance is a dead end with basis game (R081/R082). `seen`
 * holds the pieces already followed, so that a loop is found across a side load too, and `dropped_onto` the pieces that
 * something drops onto.
 */
export function laneEnds(world: BuildWorld, read: ReadonlyMap<number, BlueprintEntityRead>, data: GeometryData, pickup: BeltPiece, dropped_onto: ReadonlySet<number>, seen = new Set<number>()): EndCase {
    let piece: BeltPiece | undefined = pickup;
    while (true) {
        if (!beltPiece(piece)) return both("unknown", "unread");
        // a loop
        if (seen.has(piece.entity_number)) return both("unknown", "game");
        seen.add(piece.entity_number);
        if (piece.kind === "underground" && piece.end === "input") {
            const exit: BeltPiece | undefined = piece.partner === null ? undefined : world.piece(piece.partner);
            if (!exit) return both("dead_end", "game");
            if (hasOtherInput(world, exit, null)) return both("unknown", "game");
            piece = exit;
            continue;
        }
        const outputs = world.lineAfter(piece);
        if (outputs.length === 0) return both("dead_end", "game");
        if (outputs.length > 1) return both("unknown", "unread");
        const next: BeltPiece = outputs[0];
        if (next.kind === "loader") return loaderVoids(world, read, data, next, piece) ? both("infinite", "game") : both("unknown", "unread");
        if (next.kind === "belt") {
            // a stream that does not come in the way the next piece takes its items in side-loads onto it; or a merge
            if (piece.direction !== incomingOf(next) || hasOtherInput(world, next, piece)) return both("unknown", "game");
        } else if (next.kind === "underground") {
            if (next.direction === piece.direction) {
                if (next.end !== "input") return both("unknown", "unread");
                if (hasOtherInput(world, next, piece)) return both("unknown", "game");
            } else if (((next.direction - piece.direction) % 8 + 8) % 8 === 4) {
                // a side load into an underground piece: the lane that reaches the hood stops, the other goes on. Its end is
                // followed past an entrance that nothing else runs into
                const downstream = next.direction === (piece.direction + 4) % 16 ? 2 : 1;
                const blocked = next.end === "input" ? downstream : 3 - downstream;
                const hood = hoodLoadOf(world, piece, next, dropped_onto);
                const on = hood === null ? both("unknown", "game") : laneEnds(world, read, data, next, dropped_onto, seen);
                const landing = (hood?.landing ?? 1) - 1;
                const ends: [LaneEnd, LaneEnd] = [on.ends[landing], on.ends[landing]];
                const bases: [Basis, Basis] = [on.bases[landing], on.bases[landing]];
                ends[blocked - 1] = "dead_end";
                bases[blocked - 1] = "game";
                return { ends, bases };
            } else {
                return both("unknown", "unread");
            }
        } else {
            // a splitter
            return both("unknown", "game");
        }
        piece = next;
    }
}


const straightPiece = (p: BeltPiece) => p.kind === "underground" || (p.kind === "belt" && p.shape === "straight");


/** The pieces of the line from a pickup piece downstream, each with the tiles to it, until the line ends, turns into another belt or meets a piece seen before */
export function lineAfter(world: BuildWorld, pickup: BeltPiece): { along: Map<number, number>; order: BeltPiece[] } {
    const along = new Map<number, number>();
    const order: BeltPiece[] = [];
    let piece = pickup;
    let tiles = 0;
    while (true) {
        along.set(piece.entity_number, tiles);
        order.push(piece);
        let next: BeltPiece | null;
        let step = 1;
        if (piece.kind === "underground" && piece.end === "input") {
            next = nextPiece(world, piece);
            if (!next) break;
            step = stepTiles(world, piece, next);
        } else {
            next = nextPiece(world, piece);
            if (!next) break;
            if ((next.kind === "belt" && incomingOf(next) !== piece.direction) || (next.kind === "underground" && next.direction !== piece.direction)) break;
        }
        if (!beltPiece(next) || along.has(next.entity_number)) break;
        tiles += step;
        piece = next;
    }
    return { along, order };
}


export function pickupWay(world: BuildWorld, pickup: BeltPiece): number | false {
    if (!straightPiece(pickup)) return false;
    return lineAfter(world, pickup).order.every((p) => p.direction === pickup.direction && straightPiece(p)) ? pickup.direction : false;
}
