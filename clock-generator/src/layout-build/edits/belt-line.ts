/** The edits of a whole belt, by any of its pieces */
import { apartUndergrounds, lineOfPiece as lineOf, planBeltLine, turnedAround } from "../../build/edits/belt-changes";
import { refused } from "../../build/edits/refusals";
import { facing } from "../../build/edits/standing";
import type { EditData, EditRefusal } from "../../build/edits/types";
import { worldOf, type BuildWorld } from "../../import/world";
import type { LayoutBuild } from "../schema";
import { entitiesByNumber, entitiesOf, unchanged, type RawEntity } from "./blueprint";
import { editedBuild } from "./edited-build";
import { removeEntities } from "./entities";
import type { LayoutEdit } from "./types";

/** The pieces of the belt that a piece belongs to, or why there are none */
export function lineOfPiece(build: LayoutBuild, data: EditData, piece: number): { world: BuildWorld; line: number[] } | EditRefusal {
    return lineOf(entitiesByNumber(build), entitiesOf(build), data, piece);
}

/** Gives a whole belt another belt type, turns it around, or both */
export function setBeltLine(piece: number, { name, reverse = false }: { name?: string; reverse?: boolean }): LayoutEdit {
    return (build, data) => {
        if (name === undefined && !reverse) {
            const found = lineOfPiece(build, data, piece);
            return "kind" in found ? found : unchanged(build);
        }
        const plan = planBeltLine(entitiesByNumber(build), entitiesOf(build), data, piece, { name, reverse });
        if ("kind" in plan) return plan;
        const { world, line, names, ways } = plan;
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
        const apart = apartUndergrounds(line, world, worldOf(entities, data));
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
