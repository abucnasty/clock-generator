/** The belts of one drag over the grid */
import { planDrawBelt } from "../../build/edits/belt-changes";
import { facing, withFields } from "../../build/edits/standing";
import type { Tile } from "../../import/world";
import { entitiesByNumber, entitiesOf, highestNumber, unchanged, type RawEntity } from "./blueprint";
import { editedBuild } from "./edited-build";
import type { LayoutEdit } from "./types";

/** Draws a transport belt along the tiles. A belt on the way is turned and keeps its number; anything else there refuses the drag. */
export function drawBelt(name: string, path: readonly Tile[], { quality, direction = 0 }: { quality?: string; direction?: number } = {}): LayoutEdit {
    return (build, data) => {
        if (path.length === 0) return unchanged(build);
        const present = entitiesByNumber(build);
        const plan = planDrawBelt(present, entitiesOf(build), data, name, path, direction);
        if ("kind" in plan) return plan;
        const { redrawn: ways, added: tiles } = plan;
        const highest = highestNumber(build);
        const settings = { name, quality: quality === "normal" ? undefined : quality };
        const redrawn = new Map([...ways].map(([number, way]) => [number, facing(withFields(present.get(number)!, settings), way)]));
        const added = tiles.map(({ tile, direction: way }, index) => facing(withFields({ entity_number: highest + 1 + index, position: { x: tile.x + 0.5, y: tile.y + 0.5 } } as RawEntity, settings), way));
        const placed = added.map(entity => entity.entity_number);
        return editedBuild(build, data, {
            entities: [...entitiesOf(build).map(entity => redrawn.get(entity.entity_number) ?? entity), ...added], placed, checked: [...redrawn.keys(), ...placed],
        });
    };
}
