/** An inserter at a bend of a belt, as the pasted builds of one-item.ts take it */

/** The generator's names of the bends: the way the belt turns, and where the inserter stands */
export const BEND_PLACES = ["bend-right-upstream", "bend-right-open-side", "bend-right-terminal", "bend-left-upstream", "bend-left-open-side", "bend-left-terminal"] as const;
export type BendPlace = typeof BEND_PLACES[number];

export const isBend = (place: string): place is BendPlace => (BEND_PLACES as readonly string[]).includes(place);

interface BendBelt {
    place: BendPlace;
    /** The belt's prefix: "turbo-" */
    belt: string;
    /** The row of the bend. The inserter stands south of it, at x 1.5 */
    belt_y: number;
    /** The inserter that lays the items on each line of the belt, and the chest it takes them from; null for an empty line. Line 1 is on the left of the belt's direction */
    feeds: Record<1 | 2, { inserter: string; chest: object } | null>;
}

/** The directions north, east, south and west, clockwise */
const WAYS = [{ x: 0, y: -1 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }];
const at = (name: string, x: number, y: number, fields: object = {}) => ({ name, position: { x, y }, ...fields });

/**
 * The belt goes out north for an upstream pickup, opposite the inserter, and south towards the inserter where it ends. For
 * an open-side pickup it comes in from the north, opposite the inserter. An inserter drops onto the far side of a belt, so
 * the items of a line come from the other side. The chest at the start keeps the belt off the blueprint's edge.
 */
export function bendBelt({ place, belt, belt_y, feeds }: BendBelt): object[] {
    const turn = place.startsWith("bend-right-") ? 1 : 3;
    const way_in = place.endsWith("-open-side") ? 2 : (place.endsWith("-upstream") ? 0 : 2) + 4 - turn;
    const into = way_in % 4, out = (into + turn) % 4;
    /** The tile `steps` upstream of the bend, `left` tiles to the left of the belt */
    const upstream = (steps: number, left = 0): [number, number] => {
        const run = WAYS[into], side = WAYS[(into + 3) % 4];
        return [1.5 - steps * run.x + left * side.x, belt_y - steps * run.y + left * side.y];
    };
    const tile = (x: number, y: number, way: number) => at(`${belt}transport-belt`, x, y, { direction: 4 * way });
    const after = place.endsWith("-terminal") ? [] : [1, 2].map(steps => tile(1.5 + steps * WAYS[out].x, belt_y + steps * WAYS[out].y, out));
    return [
        tile(1.5, belt_y, out), ...after, ...[1, 2, 3, 4].map(steps => tile(...upstream(steps), into)), at("steel-chest", ...upstream(6)),
        ...([1, 2] as const).flatMap(line => {
            const feed = feeds[line];
            if (feed === null) return [];
            // from the right of the belt onto line 1, from its left onto line 2. An inserter's direction is the way it takes from
            const side = line === 1 ? -1 : 1;
            return [at(feed.inserter, ...upstream(4, side), { quality: "legendary", direction: 4 * ((into + (line === 1 ? 1 : 3)) % 4) }), at("infinity-chest", ...upstream(4, 2 * side), feed.chest)];
        }),
    ];
}
