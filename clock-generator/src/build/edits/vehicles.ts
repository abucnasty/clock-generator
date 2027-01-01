/** Where a car, tank or wagon can stand. It is not on the grid, so its box is compared with that of each entity near it. */
import { OFF_GRID_TYPES, type BuildWorld, type Point } from "../../import/world";
import { directionOf, prototypeOf, type StandingEntity } from "./standing";
import { isVehicle, tilesOf } from "./turn";
import type { EditData } from "./types";

type CollisionBox = readonly [readonly [number, number], readonly [number, number]];

/** A locomotive and the other wagons have no row in the data: they are at least as large as a cargo wagon */
const WAGON_BOX: CollisionBox = [[-0.6, -2.4], [0.6, 2.4]];
/** The game's collision layers let a car stand on these. A name with no row is a rail, a signal, a mine or something solid, such as a pole. */
const UNDER_A_CAR: readonly string[] = ["transport-belt", "underground-belt", "splitter", "loader", "loader-1x1"];
const UNDER_A_CAR_BY_NAME = /rail|land-mine/;
/** How far the box of an entity without a size is inside its tiles, at least that of a pole */
const INSET = 0.35;
/** Boxes that only touch do not collide, and a blueprint rounds positions */
const TOUCHING = 0.01;

/** A box about its middle: half its width and height, and the unit vector of its width */
interface Body { middle: Point; half: [number, number]; axis: Point }

const isCar = ({ name }: StandingEntity, data: EditData): boolean => prototypeOf(data, name)?.type === OFF_GRID_TYPES[0];

function bodyOf(entity: StandingEntity, world: BuildWorld, data: EditData): Body | undefined {
    const row = prototypeOf(data, entity.name);
    const vehicle = isVehicle(entity, data);
    const box = row?.collision_box ?? (vehicle ? WAGON_BOX : undefined);
    if (box === undefined) {
        const tiles = tilesOf(entity, world, data);
        if (tiles.length === 0) return undefined;
        const [first, last] = [tiles[0], tiles[tiles.length - 1]];
        return { middle: { x: (first.x + last.x + 1) / 2, y: (first.y + last.y + 1) / 2 }, half: [(last.x + 1 - first.x) / 2 - INSET, (last.y + 1 - first.y) / 2 - INSET], axis: { x: 1, y: 0 } };
    }
    const { orientation } = entity;
    const angle = 2 * Math.PI * (vehicle ? (typeof orientation === "number" ? orientation : 0) : directionOf(entity) / 16);
    const axis = { x: Math.cos(angle), y: Math.sin(angle) };
    const [[left, top], [right, bottom]] = box;
    const [x, y] = [(left + right) / 2, (top + bottom) / 2];
    return { middle: { x: entity.position.x + x * axis.x - y * axis.y, y: entity.position.y + x * axis.y + y * axis.x }, half: [(right - left) / 2, (bottom - top) / 2], axis };
}

/** Whether two boxes overlap: no side of either has a line that parts them */
function overlap(a: Body, b: Body): boolean {
    const sidesOf = ({ axis: { x, y } }: Body): Point[] => [{ x, y }, { x: -y, y: x }];
    const along = (one: Point, other: Point) => one.x * other.x + one.y * other.y;
    const reach = (body: Body, line: Point) => sidesOf(body).reduce((sum, side, index) => sum + body.half[index] * Math.abs(along(side, line)), 0);
    const way = { x: b.middle.x - a.middle.x, y: b.middle.y - a.middle.y };
    return [...sidesOf(a), ...sidesOf(b)].every(line => Math.abs(along(way, line)) < reach(a, line) + reach(b, line) - TOUCHING);
}

/** Whether a vehicle and another entity cannot stand where they are. Two entities on the grid never collide here: their tiles are compared. */
export function vehicleCollides(a: StandingEntity, b: StandingEntity, world: BuildWorld, data: EditData): boolean {
    const vehicles = [a, b].filter(entity => isVehicle(entity, data));
    if (vehicles.length === 0) return false;
    if (vehicles.length === 1) {
        // a wagon needs only its rail: nothing on the grid stops it
        if (!isCar(vehicles[0], data)) return false;
        const other = vehicles[0] === a ? b : a;
        const type = prototypeOf(data, other.name)?.type;
        if (type === undefined ? UNDER_A_CAR_BY_NAME.test(other.name) : UNDER_A_CAR.includes(type)) return false;
    }
    const [first, second] = [a, b].map(entity => bodyOf(entity, world, data));
    return first !== undefined && second !== undefined && overlap(first, second);
}
