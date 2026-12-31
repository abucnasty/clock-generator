/** The edits of whole entities: place, remove, move, turn and copy */
import type { Statement } from "../../build/edits/belt-statements";
import { missingEntity, refused } from "../../build/edits/refusals";
import { netTurns, turnedGroup } from "../../build/edits/turn";
import type { EditData, EditRefusal, TileStep } from "../../build/edits/types";
import type { WorldEntity } from "../../import/world";
import { worldOf } from "../../import/world";
import type { LayoutBuild } from "../schema";
import { entitiesByNumber, entitiesOf, highestNumber, unchanged, type RawEntity } from "./blueprint";
import { editedBuild } from "./edited-build";
import type { LayoutEdit } from "./types";

/** An entity to place, by the game's own keys: the edit gives its number */
export type NewEntity = Omit<WorldEntity, "entity_number"> & { entity_number?: never; [key: string]: unknown };

/** Places entities. They get the numbers after the highest one of the blueprint, in the order given. */
export function placeEntities(entities: readonly NewEntity[]): LayoutEdit {
    return (build, data) => {
        if (entities.length === 0) return unchanged(build);
        const highest = highestNumber(build);
        const added = entities.map(({ direction, ...entity }, index): RawEntity => ({ ...entity, ...(direction !== undefined && direction !== 0 && { direction }), entity_number: highest + 1 + index }));
        const placed = added.map(entity => entity.entity_number);
        return editedBuild(build, data, { entities: [...entitiesOf(build), ...added], placed, checked: placed });
    };
}

/** Removes entities with all that was added to them and all that refers to them */
export function removeEntities(numbers: readonly number[]): LayoutEdit {
    return (build, data) => {
        if (numbers.length === 0) return unchanged(build);
        const gone = new Set(numbers);
        return missingEntity(entitiesByNumber(build), gone) ?? editedBuild(build, data, { entities: entitiesOf(build).filter(({ entity_number }) => !gone.has(entity_number)) });
    };
}

export interface GroupMove { by: TileStep; quarter_turns?: number }

/** The entities of these numbers at their new place, in the order given, or why the move is none */
function groupMoved(build: LayoutBuild, data: EditData, numbers: Iterable<number>, { by, quarter_turns = 0 }: GroupMove): RawEntity[] | EditRefusal {
    const present = entitiesByNumber(build);
    const group = [...new Set(numbers)];
    const missing = missingEntity(present, group);
    if (missing !== undefined) return missing;
    if (![by.x, by.y].every(Number.isInteger)) return refused("off-grid", group);
    if (!Number.isInteger(quarter_turns)) return refused("bad-direction", group);
    return turnedGroup(group.map(number => present.get(number)!), { by, quarter_turns }, worldOf(entitiesOf(build), data), data);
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
        const by_number = new Map(moved.map(entity => [entity.entity_number, entity]));
        return editedBuild(build, data, {
            entities: entitiesOf(build).map(entity => by_number.get(entity.entity_number) ?? entity), checked: by_number.keys(), turned: turnedFlow(quarter_turns),
        });
    };
}

export const turnEntities = (numbers: readonly number[], quarter_turns: number): LayoutEdit => moveEntities(numbers, { by: { x: 0, y: 0 }, quarter_turns });

/** Copies entities with their settings, their additions and the wires between them, turned and moved as a group */
export function copyEntities(numbers: readonly number[], move: GroupMove): LayoutEdit {
    return (build, data) => {
        if (numbers.length === 0) return unchanged(build);
        const copies = groupMoved(build, data, numbers, move);
        if (!Array.isArray(copies)) return copies;
        const highest = highestNumber(build);
        const added = copies.map((entity, index) => ({ ...entity, entity_number: highest + 1 + index }));
        const placed = added.map(entity => entity.entity_number);
        return editedBuild(build, data, {
            entities: [...entitiesOf(build), ...added], placed, checked: placed,
            original_of: new Map(copies.map((entity, index) => [placed[index], entity.entity_number])), turned: turnedFlow(move.quarter_turns ?? 0),
        });
    };
}
