/**
 * What stands where an inserter takes from and drops into. The import and the page's picture both ask it here, so this file
 * loads no game data: only world.ts, for the light entry.
 */
import { mod } from '../data-types/fraction';
import { kindOfType, prototypeVectorOf, tileOf, turnedVector, type BuildWorld, type PlacedEntity, type Point, type Tile } from './world';
import type { Corners, EndEntity, GeometryRow, TargetKind, VehicleBox } from './geometry-paths';

export const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** The game keeps positions on a grid of 1/256 tile */
export const GRID = 256;

export const onGrid = (value: number) => Math.round(value * GRID) / GRID + 0;

export const VEHICLE_TYPES = ["car", "cargo-wagon"];

/** Prototype types that can receive a direct result drop from a drill or a recycler */
export const SINK_TYPES: readonly string[] = ["assembling-machine", "furnace", "rocket-silo", "container", "logistic-container", "linked-container", "infinity-container", "car", "cargo-wagon"];

/** How far into the tile under a drop an entity's box has to reach for the drop to go into it: 12/256 of a tile */
export const DROP_TILE_REACH = 12 / 256;

/** The tile a point is in, shrunk by this much on each side, is what a box must overlap to stand there */
const TILE_MARGIN = 0.01;

/** The sine and cosine of a turn by `orientation` (0 to 1, clockwise from north), exact at the quarter turns */
function turnOf(orientation: number): { c: number; s: number } {
    const quarters = orientation * 4;
    if (Number.isInteger(quarters)) {
        const q = mod(quarters, 4);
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

/** Whether a convex polygon reaches into the tile by `reach` on every side (a box that touches the edge of that area counts) */
export function reaches(polygon: readonly Point[], tile: Tile, reach: number): boolean {
    const x0 = tile.x + reach, y0 = tile.y + reach, x1 = tile.x + 1 - reach, y1 = tile.y + 1 - reach;
    const square: Point[] = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
    for (const shape of [polygon, square]) {
        for (let i = 0; i < shape.length; i += 1) {
            const p = shape[i], q = shape[(i + 1) % shape.length];
            const nx = q.y - p.y, ny = p.x - q.x;
            const along = (points: readonly Point[]) => points.map((pt) => nx * pt.x + ny * pt.y);
            const pa = along(polygon), pb = along(square);
            if (Math.max(...pa) < Math.min(...pb) || Math.max(...pb) < Math.min(...pa)) return false;
        }
    }
    return true;
}

export function targetOf(prototype: string | null): TargetKind | null {
    if (prototype === null) return null;
    const kind = kindOfType(prototype);
    return kind === "none" ? null : kind;
}

/** The point that a vector of a prototype facing north reaches from an entity */
export function reachedFrom({ position, direction }: Pick<PlacedEntity, "position" | "direction">, vector: Point): Point {
    const { x, y } = turnedVector(vector, direction);
    return { x: position.x + onGrid(x), y: position.y + onGrid(y) };
}

/** Finds what an inserter (`self`) has at a point: one entity, or null with all that it could be */
export const endFinderOf = (world: BuildWorld, vehicles: readonly VehicleBox[], rowOf: (name: string) => GeometryRow | undefined) =>
    (point: Point, self: number, side: "pickup" | "drop"): { end: EndEntity | null; candidates: number[] } => {
        const tile = tileOf(point);
        const found: { entity: PlacedEntity; box: Corners | null }[] = [];
        const holder = world.entityAt(tile);
        if (holder && holder.entity_number !== self && targetOf(holder.prototype)) found.push({ entity: holder, box: null });
        for (const v of vehicles) {
            if (v.box && v.entity_number !== self && overlapsTile(v.box, tile)) found.push({ entity: world.entity(v.entity_number)!, box: v.box });
        }
        found.sort((a, b) => a.entity.entity_number - b.entity.entity_number);
        let one = found.length === 1 ? found[0] : null;
        if (side === "pickup" && found.length === 2 && holder?.prototype === "assembling-machine") {
            const car = found.find((candidate) => candidate.entity.prototype === "car");
            const machine_box = collisionBox(holder.position, rowOf(holder.name)?.collision_box, holder.direction / 16);
            // 2026-12-row75-recording-001 measured a biochamber with a parked car.
            // The machine's box contains the pickup point, and the car's box only overlaps the tile.
            if (car?.box && machine_box && containsPoint(machine_box, point) && !containsPoint(car.box, point)) {
                one = { entity: holder, box: null };
            }
        }
        const end: EndEntity | null = one ? { entity_number: one.entity.entity_number, name: one.entity.name, target: targetOf(one.entity.prototype)!, vehicle: one.box !== null } : null;
        return { end, candidates: found.map((f) => f.entity.entity_number) };
    };
