/** Moving and turning a group of entities by whole tiles and quarter turns */
import { OFF_GRID_TYPES, type BuildWorld, type Point, type Tile } from "../../import/world";
import { directionOf, facing, prototypeOf, type StandingEntity } from "./standing";
import type { EditData, TileStep } from "./types";

/** The game gives these no direction. A vehicle has an `orientation` in its place. */
const NO_DIRECTION_TYPES: readonly string[] = ["container", "logistic-container", "infinity-container", "linked-container", "beacon", "lab", "pipe", "infinity-pipe", ...OFF_GRID_TYPES];

export const hasDirection = (type: string): boolean => !NO_DIRECTION_TYPES.includes(type);

/** Vehicles are not on the grid. A locomotive has no row in the data. */
export function isVehicle({ name, orientation }: StandingEntity, data: EditData): boolean {
    const type = prototypeOf(data, name)?.type;
    return type === undefined ? typeof orientation === "number" : OFF_GRID_TYPES.includes(type);
}

/** The first tile and the number of tiles of the smallest box that a coordinate allows: one where it is on a half, two where it is whole */
const smallestSide = (at: number): [number, number] => Number.isInteger(at) ? [at - 1, 2] : [Math.floor(at), 1];

/** The tiles that an entity stands on. One that the data has no size for has its smallest box, and a vehicle none. */
export function tilesOf(entity: StandingEntity, world: BuildWorld, data: EditData): Tile[] {
    const placed = world.entity(entity.entity_number);
    if (placed === undefined || isVehicle(entity, data)) return [];
    if (placed.placed) return placed.tiles;
    const [left, width] = smallestSide(placed.position.x), [top, height] = smallestSide(placed.position.y);
    return Array.from({ length: width * height }, (_, index) => ({ x: left + Math.floor(index / height), y: top + index % height }));
}

interface Box { x: number; y: number; width: number; height: number }

function boxOf(points: readonly Point[], size: 0 | 1): Box {
    const [xs, ys] = [points.map(({ x }) => x), points.map(({ y }) => y)];
    const [x, y] = [Math.min(...xs), Math.min(...ys)];
    return { x, y, width: Math.max(...xs) + size - x, height: Math.max(...ys) + size - y };
}

/** The box after a quarter turn about its middle. Half a tile goes down for a wide box and up for a high one, so that two turns bring it back. */
function turnedBox({ x, y, width, height }: Box, on_tiles: boolean): Box {
    const half = (width - height) / 2;
    const round = !on_tiles ? (value: number) => value : width > height ? Math.floor : Math.ceil;
    return { x: round(x + half), y: round(y - half), width: height, height: width };
}

function turnedEntity<Entity extends StandingEntity>(entity: Entity, quarter_turns: number, data: EditData): Entity {
    const { orientation } = entity;
    const type = prototypeOf(data, entity.name)?.type;
    if (isVehicle(entity, data)) return { ...entity, orientation: ((typeof orientation === "number" ? orientation : 0) + quarter_turns / 4) % 1 };
    return entity.direction === undefined && type !== undefined && !hasDirection(type) ? entity : facing(entity, (directionOf(entity) + 4 * quarter_turns) % 16);
}

/** The turns that change something, from 0 to 3 */
export const netTurns = (quarter_turns: number): number => ((quarter_turns % 4) + 4) % 4;

/** The entities turned clockwise as a group about the middle of their box, then moved */
export function turnedGroup<Entity extends StandingEntity>(entities: readonly Entity[], { by, quarter_turns }: { by: TileStep; quarter_turns: number }, world: BuildWorld, data: EditData): Entity[] {
    const turns = netTurns(quarter_turns);
    const tiles = entities.flatMap(entity => tilesOf(entity, world, data));
    // vehicles turn about their exact middle, and with other entities about the middle of those
    const on_tiles = tiles.length > 0;
    let box = on_tiles ? boxOf(tiles, 1) : boxOf(entities.map(({ position }) => position), 0);
    let positions = entities.map(({ position }) => position);
    for (let turn = 0; turn < turns; turn++) {
        const [from, to] = [box, turnedBox(box, on_tiles)];
        positions = positions.map(({ x, y }) => ({ x: to.x + from.height - (y - from.y), y: to.y + x - from.x }));
        box = to;
    }
    return entities.map((entity, index) => ({
        ...(turns === 0 ? entity : turnedEntity(entity, turns, data)),
        position: { ...entity.position, x: positions[index].x + by.x, y: positions[index].y + by.y },
    }));
}
