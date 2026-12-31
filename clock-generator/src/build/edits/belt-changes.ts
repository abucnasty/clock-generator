/** The format-free checks and plans of the belt edits, shared by both saved-build formats */
import { beltLinesOf } from "../../import/belt-lines";
import { worldOf, type BeltPiece, type BuildWorld, type Tile } from "../../import/world";
import type { Statement } from "./belt-statements";
import { missingEntity, refused } from "./refusals";
import { occupantsAt, occupantsOf } from "./room";
import { prototypeOf, type StandingEntity } from "./standing";
import type { EditData, EditRefusal } from "./types";

const behind = (direction: number) => (direction + 8) % 16;

/** The pieces of the belt that a piece belongs to, or why there are none */
export function lineOfPiece(present: ReadonlyMap<number, unknown>, entities: readonly StandingEntity[], data: EditData, piece: number): { world: BuildWorld; line: number[] } | EditRefusal {
    const missing = missingEntity(present, [piece]);
    if (missing !== undefined) return missing;
    const world = worldOf(entities, data);
    const line = [...beltLinesOf(world).values()].find(pieces => pieces.includes(piece));
    return line === undefined ? refused("other-kind", [piece]) : { world, line };
}

/** What the pieces of a belt become with another transport belt: each keeps its type and gets the belt's speed */
function namesFor(name: string, line: readonly number[], world: BuildWorld, data: EditData): Map<number, string> | EditRefusal {
    const belt = prototypeOf(data, name);
    if (belt?.type !== "transport-belt") return refused(belt === undefined ? "unknown-entity" : "other-kind", line);
    const names = new Map<number, string>();
    for (const number of line) {
        const { name: from, prototype: type } = world.entity(number)!;
        const fits = (one: string) => data[one].type === type && data[one].belt_speed === belt.belt_speed;
        const to = type === "transport-belt" ? name : fits(from) ? from : Object.keys(data).find(fits);
        if (to === undefined) return refused("other-kind", [number]);
        names.set(number, to);
    }
    return names;
}

/** The way each piece faces on the way back: against the piece that feeds it */
function waysBack(line: readonly number[], world: BuildWorld): Map<number, number> | EditRefusal {
    const pieces = line.map(number => world.piece(number)!);
    const ways = new Map<number, number>();
    for (const piece of pieces) {
        const { entity_number, direction, end, kind, partner } = piece;
        const feeders: (BeltPiece | undefined)[] = [...world.inputsOf(piece), ...(end === "output" && partner !== null ? [world.piece(partner)] : [])];
        const from = feeders[0]?.direction ?? direction;
        // only a belt can bend: what comes from the side of another piece has no way back
        if (kind !== "splitter" && (feeders.length > 1 || (kind !== "belt" && from !== direction))) return refused("belt-branches", [entity_number]);
        ways.set(entity_number, behind(kind === "splitter" ? direction : from));
    }
    return ways;
}

/** Each side of the belt keeps its items, so the lanes change places when the belt turns around */
export const turnedAround = (statement: Statement): Statement => ({
    ...statement,
    ...(statement.lane !== 0 && { lane: statement.lane === 1 ? 2 as const : 1 as const }),
    ...(statement.field === "flow_direction" && typeof statement.value === "number" && { value: behind(statement.value) }),
});

/** The names and directions of a whole belt after renaming, reversing or both */
export function planBeltLine(
    present: ReadonlyMap<number, unknown>, entities: readonly StandingEntity[], data: EditData, piece: number, { name, reverse }: { name?: string; reverse: boolean },
): { world: BuildWorld; line: number[]; names: Map<number, string>; ways: Map<number, number> } | EditRefusal {
    const found = lineOfPiece(present, entities, data, piece);
    if ("kind" in found) return found;
    const { world, line } = found;
    const names = name === undefined ? new Map<number, string>() : namesFor(name, line, world, data);
    if ("kind" in names) return names;
    const ways = reverse ? waysBack(line, world) : new Map<number, number>();
    if ("kind" in ways) return ways;
    return { world, line, names, ways };
}

/** All underground pieces in the build whose partner changed (including pairs on other lines) */
export function apartUndergrounds(_line: readonly number[], before: BuildWorld, after: BuildWorld): number[] {
    return before.pieces
        .filter(({ entity_number, partner }) => partner !== null && after.piece(entity_number)?.partner !== partner)
        .map(({ entity_number }) => entity_number);
}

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

/** The belts to turn and the tiles to place for a drag of one transport belt, or why the drag is refused */
export function planDrawBelt(
    present: ReadonlyMap<number, StandingEntity>, entities: readonly StandingEntity[], data: EditData, name: string, path: readonly Tile[], direction: number,
): { redrawn: Map<number, number>; added: { tile: Tile; direction: number }[] } | EditRefusal {
    const type = prototypeOf(data, name)?.type;
    if (type !== "transport-belt") return refused(type === undefined ? "unknown-entity" : "other-kind", []);
    if (!path.every(({ x, y }) => Number.isInteger(x) && Number.isInteger(y))) return refused("off-grid", []);
    const directions = directionsOf(path, direction);
    if (directions === null) return refused("not-a-path", []);
    const occupants = occupantsOf({ entities: present, world: worldOf(entities, data) }, data);
    const redrawn = new Map<number, number>();
    const added: { tile: Tile; direction: number }[] = [];
    for (const { tile, direction: way } of directions.values()) {
        const there = occupantsAt(occupants, tile);
        const other = there.find(number => prototypeOf(data, present.get(number)!.name)?.type !== "transport-belt");
        if (other !== undefined) return refused("occupied", [other], { tile });
        for (const number of there) redrawn.set(number, way);
        if (there.length === 0) added.push({ tile, direction: way });
    }
    return { redrawn, added };
}
