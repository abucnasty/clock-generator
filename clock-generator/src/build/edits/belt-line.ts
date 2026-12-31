/** The edits of a whole belt on records, by any of its pieces */
import type { EntityRecord } from "../../entities/record/all";
import { worldOf } from "../../import/world";
import { apartUndergrounds, lineOfPiece, planBeltLine, turnedAround } from "./belt-changes";
import { editedBuild } from "./edited-build";
import { removeEntities } from "./entities";
import { recordsByNumber, standingOf, unchanged, withSettings, type LayoutEdit } from "./records";
import { refused } from "./refusals";
import { withFields } from "./standing";

/** Gives a whole belt another belt type, turns it around, or both */
export function setBeltLine(piece: number, { name, reverse = false }: { name?: string; reverse?: boolean }): LayoutEdit {
    return (build, data) => {
        if (name === undefined && !reverse) {
            const found = lineOfPiece(recordsByNumber(build), build.entities.map(standingOf), data, piece);
            return "kind" in found ? found : unchanged(build);
        }
        const plan = planBeltLine(recordsByNumber(build), build.entities.map(standingOf), data, piece, { name, reverse });
        if ("kind" in plan) return plan;
        const { world, line, names, ways } = plan;
        const members = new Set(line);
        const entities = build.entities.map((record): EntityRecord => {
            const { entity_number: number } = record;
            if (!members.has(number)) return record;
            const renamed = names.has(number) ? withFields(record, { prototype: names.get(number)! }) : record;
            const way = ways.get(number);
            if (way === undefined) return renamed;
            const { end } = world.piece(number)!;
            return withSettings(renamed, { direction: way === 0 ? undefined : way, ...(end !== null && { type: end === "input" ? "output" : "input" }) });
        });
        const apart = apartUndergrounds(line, world, worldOf(entities.map(standingOf), data));
        if (apart.length > 0) return refused("underground-too-far", apart);
        return editedBuild(build, data, { entities, checked: names.keys(), ...(reverse && { turned: turnedAround }) });
    };
}

/** Removes a whole belt */
export function removeBeltLine(piece: number): LayoutEdit {
    return (build, data) => {
        const found = lineOfPiece(recordsByNumber(build), build.entities.map(standingOf), data, piece);
        return "kind" in found ? found : removeEntities(found.line)(build, data);
    };
}
