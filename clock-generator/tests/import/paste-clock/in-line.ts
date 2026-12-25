/** An inserter in line with an underground belt, as the pasted builds of one-item.ts and two-items.ts take it */

/** In front of an underground belt's entrance, in front of its exit, where the belt ends, or behind its exit, over the hood */
export type InLinePlace = "front-entrance" | "front-exit" | "over-hood-exit";
export const IN_LINE_PLACES = ["front-entrance", "front-exit", "over-hood-exit"] as const satisfies readonly InLinePlace[];

export const isInLine = (place: string): place is InLinePlace => (IN_LINE_PLACES as readonly string[]).includes(place);

interface InLineBelt {
    place: InLinePlace;
    /** The belt's prefix: "turbo-" */
    belt: string;
    /** The row of the tile that the inserter takes from. The inserter stands south of it, at x 1.5 */
    belt_y: number;
    /** Whether the inserter is mirrored: it then takes from lane 2 first */
    mirrored: boolean;
    /** The inserter that lays the items on the belt, and the chest it takes them from; null for an empty lane. The near lane is the one the inserter takes from first */
    feeds: Record<"near" | "far", { inserter: string; chest: object } | null>;
}

const at = (name: string, x: number, y: number, fields: object = {}) => ({ name, position: { x, y }, ...fields });

/**
 * The belt runs south towards the inserter, or north away from it over the hood, under the machine. Lane 1 is on the left
 * of a belt's direction. An inserter drops onto the far side of a belt, so the items of the west lane come from the east.
 * The chest at the start keeps the belt off the blueprint's edge.
 */
export function inLineBelt({ place, belt, belt_y, mirrored, feeds }: InLineBelt): object[] {
    const north = place === "over-hood-exit";
    const direction = north ? 0 : 8;
    const tile = (y: number) => at(`${belt}transport-belt`, 1.5, y, { direction });
    const underground = (y: number, type: "input" | "output") => at(`${belt}underground-belt`, 1.5, y, { direction, type });
    const upstream = north ? 1 : -1;
    const [pieces, first] = place === "front-entrance" ? [[underground(belt_y, "input"), underground(5.5, "output"), tile(6.5)], belt_y - 1]
        : place === "front-exit" ? [[underground(belt_y - 4, "input"), underground(belt_y, "output")], belt_y - 5]
            : [[underground(5.5, "input"), underground(belt_y, "output"), tile(belt_y - 1)], 6.5];
    const feed_y = first + upstream;
    /** Lane 1 lies west on a belt that runs north, east on one that runs south */
    const west_lane = north ? 1 : 2;
    return [
        tile(first), tile(feed_y), at("steel-chest", 1.5, feed_y + 3 * upstream), ...pieces,
        ...(["near", "far"] as const).flatMap(lane => {
            const feed = feeds[lane];
            if (feed === null) return [];
            const side = ((lane === "near") === !mirrored ? 1 : 2) === west_lane ? 1 : -1;
            return [at(feed.inserter, 1.5 + side, feed_y, { quality: "legendary", direction: side < 0 ? 12 : 4 }), at("infinity-chest", 1.5 + 2 * side, feed_y, feed.chest)];
        }),
    ];
}
