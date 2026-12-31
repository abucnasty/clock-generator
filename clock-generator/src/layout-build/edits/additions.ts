/** The edits of what the blueprint cannot hold: the additions of entities and of belts */
import { missingEntity, refused } from "../../build/edits/refusals";
import { withFields } from "../../build/edits/standing";
import type { EntityAddition, LayoutBuild } from "../schema";
import { fieldsOf, removedLanes, statementsOf, tableOf } from "./belt-statements";
import { entitiesByNumber, unchanged } from "./blueprint";
import { lineOfPiece } from "./belt-line";
import { orNone } from "./edited-build";
import type { BeltAdditionPatch, LayoutEdit } from "./types";

/** A change of an entity's additions: `undefined` removes a field, any other value states it */
export type EntityAdditionPatch = { [Key in keyof EntityAddition]?: EntityAddition[Key] | undefined };

/** The build with one table of its additions replaced: tables that are empty are left out */
export const withAdditionTable = (build: LayoutBuild, tables: Partial<Record<keyof NonNullable<LayoutBuild["additions"]>, object | undefined>>): LayoutBuild =>
    withFields(build, { additions: orNone(withFields(build.additions ?? {}, tables)) });

/** States or removes additions of entities */
export function setEntityAdditions(numbers: readonly number[], patch: EntityAdditionPatch): LayoutEdit {
    return build => {
        if (numbers.length === 0) return unchanged(build);
        const missing = missingEntity(entitiesByNumber(build), numbers);
        if (missing !== undefined) return missing;
        // the blueprint holds both where no circuit sets them, and the reader refuses the addition
        for (const field of ["recipe", "filters"] as const) {
            const held = patch[field] === undefined ? [] : numbers.filter(number => build.circuit_set?.[number]?.includes(field) !== true);
            if (held.length > 0) return refused("not-a-setting", held, { reason: "No circuit sets this, so it is a setting of the blueprint." });
        }
        const table = build.additions?.entities;
        const entities = withFields({ ...table }, Object.fromEntries(numbers.map(number => {
            const addition = withFields({ ...table?.[number] }, patch);
            return [number, Object.keys(addition).length === 0 ? undefined : addition];
        })));
        return { ...unchanged(build), build: withAdditionTable(build, { entities: Object.keys(entities).length === 0 ? undefined : entities }) };
    };
}

/** States additions of a belt on one piece and nowhere else on the belt, or removes them from the whole belt */
export function setBeltAdditions(piece: number, patch: BeltAdditionPatch): LayoutEdit {
    return (build, data) => {
        const found = lineOfPiece(build, data, piece);
        if ("kind" in found) return found;
        const line = new Set(found.line);
        const fields = fieldsOf(patch);
        const lanes = removedLanes(patch);
        const others = statementsOf(build.additions?.belts).filter(({ at, lane, field }) =>
            !line.has(at) || !(lanes.includes(lane) || fields.some(one => one.lane === lane && one.field === field)));
        const stated = fields.filter(({ value }) => value !== undefined).map(field => ({ at: piece, ...field }));
        return { ...unchanged(build), build: withAdditionTable(build, { belts: tableOf([...others, ...stated]) }) };
    };
}
