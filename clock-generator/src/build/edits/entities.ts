/** The edits of whole entities: place, remove, move, turn and copy */
import type { EntityRecord } from "../../entities/record/all";
import { kindOf } from "../../entities/record/kinds";
import { worldOf, type WorldEntity } from "../../import/world";
import type { StoredBuild } from "../build";
import type { Statement } from "./belt-statements";
import { editedBuild } from "./edited-build";
import { newNumbers, recordsByNumber, standingOf, unchanged, withSettings, type LayoutEdit } from "./records";
import { missingEntity, refused } from "./refusals";
import { isVehicle, netTurns, turnedGroup } from "./turn";
import { prototypeOf, withFields } from "./standing";
import type { EditData, EditRefusal, TileStep } from "./types";
import { withValues, type EntityValues } from "./values";

/** An entity to place, by the game's own keys: the edit gives its number. `setModules` puts modules into it. */
export type NewEntity = Omit<WorldEntity, "entity_number"> & Omit<EntityValues, keyof WorldEntity> & { entity_number?: never; orientation?: number };

function newRecord({ name, position: { x, y }, direction = 0, orientation, ...values }: NewEntity, entity_number: number, data: EditData): EntityRecord | EditRefusal {
    const type = prototypeOf(data, name)?.type;
    if (type === undefined) return refused("unknown-entity", []);
    if (![x, y].every(Number.isFinite)) return refused("off-grid", []);
    if (!Number.isInteger(direction) || direction < 0 || direction > 15) return refused("bad-direction", []);
    const placed = { kind: kindOf(name, type), prototype: name, entity_number, position: { x, y }, ...(direction !== 0 && { direction }) } as EntityRecord;
    if (orientation !== undefined && !(isVehicle(standingOf(placed), data) && Number.isFinite(orientation))) return refused("not-a-setting", []);
    const record = withValues(orientation === undefined ? placed : withFields(placed, { orientation }), values, data);
    return record.kind === "refused" ? { ...record, entities: [] } : record;
}

/** Places entities. They get the numbers after the highest one of the build, in the order given. */
export function placeEntities(entities: readonly NewEntity[]): LayoutEdit {
    return (build, data) => {
        if (entities.length === 0) return unchanged(build);
        const placed = newNumbers(build, entities.length);
        if (!Array.isArray(placed)) return placed;
        const added: EntityRecord[] = [];
        for (const [index, entity] of entities.entries()) {
            const record = newRecord(entity, placed[index], data);
            if (record.kind === "refused") return record;
            added.push(record);
        }
        return editedBuild(build, data, { entities: [...build.entities, ...added], placed, checked: placed });
    };
}

/** Removes entities with all that was stated for them and all that refers to them */
export function removeEntities(numbers: readonly number[]): LayoutEdit {
    return (build, data) => {
        if (numbers.length === 0) return unchanged(build);
        const gone = new Set(numbers);
        return missingEntity(recordsByNumber(build), gone) ?? editedBuild(build, data, { entities: build.entities.filter(({ entity_number }) => !gone.has(entity_number)) });
    };
}

export interface GroupMove { by: TileStep; quarter_turns?: number }

/** The records of these numbers at their new place, in the order given, or why the move is none */
function groupMoved(build: StoredBuild, data: EditData, numbers: Iterable<number>, { by, quarter_turns = 0 }: GroupMove): EntityRecord[] | EditRefusal {
    const present = recordsByNumber(build);
    const group = [...new Set(numbers)];
    const missing = missingEntity(present, group);
    if (missing !== undefined) return missing;
    if (![by.x, by.y].every(Number.isInteger)) return refused("off-grid", group);
    if (!Number.isInteger(quarter_turns)) return refused("bad-direction", group);
    const records = group.map(number => present.get(number)!);
    const moved_group = turnedGroup(records.map(standingOf), { by, quarter_turns }, worldOf(build.entities.map(standingOf), data), data);
    if (moved_group.some(({ position: { x, y } }) => !Number.isFinite(x) || !Number.isFinite(y))) return refused("off-grid", group);
    return moved_group.map(({ position, direction, orientation }, index) => {
        const moved = withFields(records[index], { position });
        return netTurns(quarter_turns) === 0 ? moved : withSettings(moved, { direction, ...(orientation !== undefined && { orientation }) });
    });
}

/** The flow direction of a belt turns with it */
const turnedFlow = (quarter_turns: number) => (statement: Statement): Statement => statement.field === "flow_direction" && typeof statement.value === "number"
    ? { ...statement, value: (statement.value + 4 * netTurns(quarter_turns)) % 16 } : statement;

/** Turns entities clockwise as a group about its middle, then moves them */
export function moveEntities(numbers: readonly number[], move: GroupMove): LayoutEdit {
    return (build, data) => {
        if (numbers.length === 0) return unchanged(build);
        const moved = groupMoved(build, data, numbers, move);
        if (!Array.isArray(moved)) return moved;
        const { by, quarter_turns = 0 } = move;
        if (by.x === 0 && by.y === 0 && netTurns(quarter_turns) === 0) return unchanged(build);
        const by_number = new Map(moved.map(record => [record.entity_number, record]));
        return editedBuild(build, data, {
            entities: build.entities.map(record => by_number.get(record.entity_number) ?? record), checked: by_number.keys(), turned: turnedFlow(quarter_turns),
        });
    };
}

export const turnEntities = (numbers: readonly number[], quarter_turns: number): LayoutEdit => moveEntities(numbers, { by: { x: 0, y: 0 }, quarter_turns });

/** Copies entities with their settings, what is stated for them and the wires between them, turned and moved as a group */
export function copyEntities(numbers: readonly number[], move: GroupMove): LayoutEdit {
    return (build, data) => {
        if (numbers.length === 0) return unchanged(build);
        const copies = groupMoved(build, data, numbers, move);
        if (!Array.isArray(copies)) return copies;
        const placed = newNumbers(build, copies.length);
        if (!Array.isArray(placed)) return placed;
        const added = copies.map((record, index) => withFields(record, { entity_number: placed[index], number: undefined }));
        return editedBuild(build, data, {
            entities: [...build.entities, ...added], placed, checked: placed,
            original_of: new Map(copies.map(({ entity_number }, index) => [placed[index], entity_number])), turned: turnedFlow(move.quarter_turns ?? 0),
        });
    };
}
