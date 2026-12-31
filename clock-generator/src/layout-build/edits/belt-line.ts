/** The edits of a whole belt, by any of its pieces */
import type { Statement } from "../../build/edits/belt-statements";
import { missingEntity, refused } from "../../build/edits/refusals";
import { facing, prototypeOf } from "../../build/edits/standing";
import type { EditData, EditRefusal } from "../../build/edits/types";
import { beltLinesOf } from "../../import/belt-lines";
import { worldOf, type BeltPiece, type BuildWorld } from "../../import/world";
import type { LayoutBuild } from "../schema";
import { entitiesByNumber, entitiesOf, unchanged, type RawEntity } from "./blueprint";
import { editedBuild } from "./edited-build";
import { removeEntities } from "./entities";
import type { LayoutEdit } from "./types";

/** The pieces of the belt that a piece belongs to, or why there are none */
export function lineOfPiece(build: LayoutBuild, data: EditData, piece: number): { world: BuildWorld; line: number[] } | EditRefusal {
    const missing = missingEntity(entitiesByNumber(build), [piece]);
    if (missing !== undefined) return missing;
    const world = worldOf(entitiesOf(build), data);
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

const behind = (direction: number) => (direction + 8) % 16;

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
const turnedAround = (statement: Statement): Statement => ({
    ...statement,
    ...(statement.lane !== 0 && { lane: statement.lane === 1 ? 2 as const : 1 as const }),
    ...(statement.field === "flow_direction" && typeof statement.value === "number" && { value: behind(statement.value) }),
});

/** Gives a whole belt another belt type, turns it around, or both */
export function setBeltLine(piece: number, { name, reverse = false }: { name?: string; reverse?: boolean }): LayoutEdit {
    return (build, data) => {
        const found = lineOfPiece(build, data, piece);
        if ("kind" in found) return found;
        const { world, line } = found;
        if (name === undefined && !reverse) return unchanged(build);
        const names = name === undefined ? new Map<number, string>() : namesFor(name, line, world, data);
        if ("kind" in names) return names;
        const ways = reverse ? waysBack(line, world) : new Map<number, number>();
        if ("kind" in ways) return ways;
        const members = new Set(line);
        const entities = entitiesOf(build).map((entity): RawEntity => {
            const { entity_number: number } = entity;
            if (!members.has(number)) return entity;
            const renamed = { ...entity, name: names.get(number) ?? entity.name };
            const way = ways.get(number);
            if (way === undefined) return renamed;
            const { end } = world.piece(number)!;
            return facing({ ...renamed, ...(end !== null && { type: end === "input" ? "output" : "input" }) }, way);
        });
        const after = worldOf(entities, data);
        const apart = line.filter(number => {
            const { partner } = world.piece(number)!;
            return partner !== null && after.piece(number)?.partner !== partner;
        });
        if (apart.length > 0) return refused("underground-too-far", apart);
        return editedBuild(build, data, { entities, checked: names.keys(), ...(reverse && { turned: turnedAround }) });
    };
}

/** Removes a whole belt */
export function removeBeltLine(piece: number): LayoutEdit {
    return (build, data) => {
        const found = lineOfPiece(build, data, piece);
        return "kind" in found ? found : removeEntities(found.line)(build, data);
    };
}
