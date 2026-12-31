/** The belts of one drag over the grid */
import { refused } from "../../build/edits/refusals";
import { occupantsAt, occupantsOf } from "../../build/edits/room";
import { facing, prototypeOf, withFields } from "../../build/edits/standing";
import { worldOf, type Tile } from "../../import/world";
import { entitiesByNumber, entitiesOf, highestNumber, unchanged, type RawEntity } from "./blueprint";
import { editedBuild } from "./edited-build";
import type { LayoutEdit } from "./types";

const WAYS: Readonly<Record<string, number>> = { "0,-1": 0, "1,0": 4, "0,1": 8, "-1,0": 12 };

/** The way from a tile to the one beside it, undefined for any other tile */
const wayTo = (from: Tile, to: Tile): number | undefined => WAYS[`${to.x - from.x},${to.y - from.y}`];

/** The direction of the belt on each tile. A tile that the drag crosses again faces the way of the last crossing, and one that the drag ends on again keeps its way. */
function directionsOf(path: readonly Tile[], single: number): Map<string, { tile: Tile; direction: number }> | null {
    const directions = new Map<string, { tile: Tile; direction: number }>();
    let way = single;
    for (const [index, tile] of path.entries()) {
        const key = `${tile.x},${tile.y}`;
        if (index + 1 < path.length) {
            const next = wayTo(tile, path[index + 1]);
            if (next === undefined) return null;
            way = next;
        } else if (directions.has(key)) continue;
        directions.set(key, { tile, direction: way });
    }
    return directions;
}

/** Draws a transport belt along the tiles. A belt on the way is turned and keeps its number; anything else there refuses the drag. */
export function drawBelt(name: string, path: readonly Tile[], { quality, direction = 0 }: { quality?: string; direction?: number } = {}): LayoutEdit {
    return (build, data) => {
        if (path.length === 0) return unchanged(build);
        const type = prototypeOf(data, name)?.type;
        if (type !== "transport-belt") return refused(type === undefined ? "unknown-entity" : "other-kind", []);
        if (!path.every(({ x, y }) => Number.isInteger(x) && Number.isInteger(y))) return refused("off-grid", []);
        const directions = directionsOf(path, direction);
        if (directions === null) return refused("not-a-path", []);

        const present = entitiesByNumber(build);
        const occupants = occupantsOf({ entities: present, world: worldOf(entitiesOf(build), data) }, data);
        const highest = highestNumber(build);
        const settings = { name, quality: quality === "normal" ? undefined : quality };
        const redrawn = new Map<number, RawEntity>();
        const added: RawEntity[] = [];
        for (const { tile, direction: way } of directions.values()) {
            const there = occupantsAt(occupants, tile);
            const other = there.find(number => prototypeOf(data, present.get(number)!.name)?.type !== "transport-belt");
            if (other !== undefined) return refused("occupied", [other], { tile });
            for (const number of there) redrawn.set(number, facing(withFields(present.get(number)!, settings), way));
            if (there.length > 0) continue;
            added.push(facing(withFields({ entity_number: highest + 1 + added.length, position: { x: tile.x + 0.5, y: tile.y + 0.5 } } as RawEntity, settings), way));
        }
        const placed = added.map(entity => entity.entity_number);
        return editedBuild(build, data, {
            entities: [...entitiesOf(build).map(entity => redrawn.get(entity.entity_number) ?? entity), ...added], placed, checked: [...redrawn.keys(), ...placed],
        });
    };
}
