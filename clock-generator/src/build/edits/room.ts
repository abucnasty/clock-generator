/** Whether each entity that an edit placed, moved, turned, copied or gave another name can stand where it is */
import type { BuildWorld, Tile } from "../../import/world";
import { refused } from "./refusals";
import { CARDINAL, directionOf, prototypeOf, type StandingEntity } from "./standing";
import { hasDirection, isVehicle, tilesOf } from "./turn";
import type { EditData, EditRefusal } from "./types";
import { vehicleCollides } from "./vehicles";

/** The entities by number and the world they stand in */
export interface Standing { entities: ReadonlyMap<number, StandingEntity>; world: BuildWorld }

const keyOf = ({ x, y }: Tile) => `${x},${y}`;

/** The entities on each tile, those with no size included */
export function occupantsOf({ entities, world }: Standing, data: EditData): Map<string, number[]> {
    const occupants = new Map<string, number[]>();
    for (const [number, entity] of entities) for (const tile of tilesOf(entity, world, data)) {
        const there = occupants.get(keyOf(tile));
        if (there) there.push(number);
        else occupants.set(keyOf(tile), [number]);
    }
    return occupants;
}

export const occupantsAt = (occupants: ReadonlyMap<string, number[]>, tile: Tile): readonly number[] => occupants.get(keyOf(tile)) ?? [];

/** `checked` are the numbers after the edit, and `original_of` has the entity that a copy is of */
export function roomProblem(before: Standing, after: Standing, checked: readonly number[], original_of: ReadonlyMap<number, number>, data: EditData): EditRefusal | undefined {
    if (checked.length === 0) return undefined;
    const known = (...numbers: number[]) => numbers.map(number => original_of.get(number) ?? number).filter(number => before.entities.has(number));
    const off_grid = new Set(after.world.problems.filter(({ code }) => code === "off-grid").map(problem => problem.entity_number));
    const occupants = occupantsOf(after, data);
    // a pasted build can have entities that overlap: a pair that did before the edit blocks nothing, nor do the copies of both
    const overlapped = (a: number, b: number) => {
        if (original_of.has(a) !== original_of.has(b)) return false;
        const [first, second] = [a, b].map(number => before.entities.get(original_of.get(number) ?? number));
        if (first === undefined || second === undefined) return false;
        if (vehicleCollides(first, second, before.world, data)) return true;
        const tiles = new Set(tilesOf(first, before.world, data).map(keyOf));
        return tilesOf(second, before.world, data).some(tile => tiles.has(keyOf(tile)));
    };
    const all = [...after.entities.values()];
    const vehicles = all.filter(entity => isVehicle(entity, data));
    for (const number of [...checked].sort((a, b) => a - b)) {
        const entity = after.entities.get(number)!;
        const type = prototypeOf(data, entity.name)?.type;
        if (type === undefined && known(number).length === 0) return refused("unknown-entity", []);
        if (after.world.entity(number) === undefined) return refused("off-grid", known(number));
        const is_vehicle = isVehicle(entity, data);
        const hit = (is_vehicle ? all : vehicles).find(other => other !== entity && vehicleCollides(entity, other, after.world, data) && !overlapped(number, other.entity_number));
        if (hit !== undefined) {
            const { x, y } = (is_vehicle ? entity : hit).position;
            return refused("occupied", known(number, hit.entity_number), { tile: { x: Math.floor(x), y: Math.floor(y) } });
        }
        if (is_vehicle) continue;
        if (type !== undefined && hasDirection(type) && !CARDINAL.includes(directionOf(entity))) return refused("bad-direction", known(number));
        if (off_grid.has(number)) return refused("off-grid", known(number));
        for (const tile of tilesOf(entity, after.world, data)) {
            const other = occupantsAt(occupants, tile).find(there => there !== number && !overlapped(number, there));
            if (other !== undefined) return refused("occupied", known(number, other), { tile });
        }
    }
    return undefined;
}
