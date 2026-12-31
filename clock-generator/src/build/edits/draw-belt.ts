/** The belts of one drag over the grid on records */
import type { EntityRecord } from "../../entities/record/all";
import { kindOf } from "../../entities/record/kinds";
import type { Tile } from "../../import/world";
import { planDrawBelt } from "./belt-changes";
import { editedBuild } from "./edited-build";
import { newNumbers, standingOf, unchanged, withSettings, type LayoutEdit } from "./records";
import { refused } from "./refusals";
import { prototypeOf, withFields } from "./standing";
import { anyText } from "./takers";

/** Draws a transport belt along the tiles. A belt on the way is turned and keeps its number; anything else there refuses the drag. */
export function drawBelt(name: string, path: readonly Tile[], { quality, direction = 0 }: { quality?: string; direction?: number } = {}): LayoutEdit {
    return (build, data) => {
        if (path.length === 0) return unchanged(build);
        if (quality !== undefined && anyText(quality) === undefined) return refused("wrong-value", []);
        const standing = build.entities.map(standingOf);
        const plan = planDrawBelt(new Map(standing.map(entity => [entity.entity_number, entity])), standing, data, name, path, direction);
        if ("kind" in plan) return plan;
        const { redrawn, added: tiles } = plan;
        const placed = newNumbers(build, tiles.length);
        if (!Array.isArray(placed)) return placed;
        const kind = kindOf(name, prototypeOf(data, name)!.type);
        const settings = { quality: quality === "normal" ? undefined : quality };
        const added = tiles.map(({ tile, direction: way }, index): EntityRecord => withFields({
            kind, prototype: name, entity_number: placed[index], position: { x: tile.x + 0.5, y: tile.y + 0.5 },
            ...(way !== 0 && { direction: way }),
        } as EntityRecord, settings));
        const entities = [
            ...build.entities.map(record => {
                const way = redrawn.get(record.entity_number);
                return way === undefined ? record : withSettings(withFields(record, { prototype: name }), { ...settings, direction: way === 0 ? undefined : way });
            }),
            ...added,
        ];
        return editedBuild(build, data, { entities, placed, checked: [...redrawn.keys(), ...placed] });
    };
}
