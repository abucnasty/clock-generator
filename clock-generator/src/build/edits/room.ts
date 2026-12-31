/** Whether each entity that an edit placed, moved, turned, copied or gave another name can stand where it is */
import type { BuildWorld, PlacedEntity, Tile } from "../../import/world";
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

/** Incremental room check backed by one occupancy map, sharing the single rule of `roomProblem` */
export interface RoomChecker {
    check(number: number): EditRefusal | undefined;
    checkCandidate(entity: StandingEntity, placed: PlacedEntity, is_off_grid: boolean): EditRefusal | undefined;
    commit(entity: StandingEntity, placed: PlacedEntity, is_off_grid: boolean): void;
}

/** One shared rule for `roomProblem` and incremental placement: checks an entity against the current occupancy and vehicles */
export function roomCheckerOf(before: Standing, after: Standing, original_of: ReadonlyMap<number, number>, data: EditData): RoomChecker {
    const known = (...numbers: number[]) => numbers.map(number => original_of.get(number) ?? number).filter(number => before.entities.has(number));
    const entities = new Map(after.entities);
    const order_of = new Map<number, number>();
    let order_index = 0;
    for (const number of entities.keys()) order_of.set(number, order_index++);
    const placed_by_number = new Map(after.world.entities.map(entity => [entity.entity_number, entity]));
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
    const vehicles = [...entities.values()].filter(entity => isVehicle(entity, data));
    const worldWith = (override_number?: number, override_placed?: PlacedEntity): BuildWorld => ({
        ...after.world,
        entity: number => number === override_number ? override_placed : placed_by_number.get(number),
    });
    const checkOne = (entity: StandingEntity, placed: PlacedEntity | undefined, is_off_grid: boolean, world: BuildWorld): EditRefusal | undefined => {
        const number = entity.entity_number;
        const type = prototypeOf(data, entity.name)?.type;
        if (type === undefined && known(number).length === 0) return refused("unknown-entity", []);
        if (placed === undefined) return refused("off-grid", known(number));
        const is_vehicle = isVehicle(entity, data);
        const hit = (is_vehicle ? [...entities.values()] : vehicles).find(
            other => other.entity_number !== number && vehicleCollides(entity, other, world, data) && !overlapped(number, other.entity_number),
        );
        if (hit !== undefined) {
            const { x, y } = (is_vehicle ? entity : hit).position;
            return refused("occupied", known(number, hit.entity_number), { tile: { x: Math.floor(x), y: Math.floor(y) } });
        }
        if (is_vehicle) return undefined;
        if (type !== undefined && hasDirection(type) && !CARDINAL.includes(directionOf(entity))) return refused("bad-direction", known(number));
        if (is_off_grid) return refused("off-grid", known(number));
        for (const tile of tilesOf(entity, world, data)) {
            const other = occupantsAt(occupants, tile).find(there => there !== number && !overlapped(number, there));
            if (other !== undefined) return refused("occupied", known(number, other), { tile });
        }
        return undefined;
    };
    return {
        check(number) {
            return checkOne(entities.get(number)!, placed_by_number.get(number), off_grid.has(number), worldWith());
        },
        checkCandidate(entity, placed, is_off_grid) {
            return checkOne(entity, placed, is_off_grid, worldWith(entity.entity_number, placed));
        },
        commit(entity, placed, is_off_grid) {
            const number = entity.entity_number;
            const previous = entities.get(number);
            if (previous !== undefined) {
                for (const tile of tilesOf(previous, worldWith(), data)) {
                    const key = keyOf(tile);
                    const there = occupants.get(key);
                    if (there === undefined) continue;
                    const index = there.indexOf(number);
                    if (index >= 0) there.splice(index, 1);
                    if (there.length === 0) occupants.delete(key);
                }
            }
            entities.set(number, entity);
            if (!order_of.has(number)) order_of.set(number, order_index++);
            placed_by_number.set(number, placed);
            if (is_off_grid) off_grid.add(number);
            else off_grid.delete(number);
            for (const tile of tilesOf(entity, worldWith(), data)) {
                const key = keyOf(tile);
                const there = occupants.get(key);
                if (there === undefined) occupants.set(key, [number]);
                else {
                    there.push(number);
                    if (there.length > 1) there.sort((a, b) => (order_of.get(a) ?? 0) - (order_of.get(b) ?? 0));
                }
            }
        },
    };
}

/** `checked` are the numbers after the edit, and `original_of` has the entity that a copy is of */
export function roomProblem(before: Standing, after: Standing, checked: readonly number[], original_of: ReadonlyMap<number, number>, data: EditData): EditRefusal | undefined {
    if (checked.length === 0) return undefined;
    const checker = roomCheckerOf(before, after, original_of, data);
    for (const number of [...checked].sort((a, b) => a - b)) {
        const problem = checker.check(number);
        if (problem !== undefined) return problem;
    }
    return undefined;
}
