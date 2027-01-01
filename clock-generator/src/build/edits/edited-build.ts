/** The build with other entities, and all that refers to them brought along: each edit that places, moves or removes ends here */
import { keepReferences } from "../../blueprint-io/references";
import type { EntityRecord } from "../../entities/record/all";
import { worldOf } from "../../import/world";
import type { StoredBuild } from "../build";
import type { BuildHead } from "../head";
import type { Statement } from "./belt-statements";
import { carriedStatements, keptBeltNumbers } from "./carried-belts";
import { beltNumbersOf, isEmpty, recordsByNumber, standingOf, statementsIn, withStatements, type EditOutcome } from "./records";
import { roomProblem, type Standing } from "./room";
import { withFields } from "./standing";
import type { EditData } from "./types";

export interface EntityChange {
    /** All entities of the build after the edit. One that the edit does not touch is the same object. */
    entities: readonly EntityRecord[];
    placed?: readonly number[];
    /** The entity that each copy is of */
    original_of?: ReadonlyMap<number, number>;
    /** The entities that the edit placed, moved, turned, copied or gave another prototype */
    checked?: Iterable<number>;
    /** What becomes of a statement for a belt on a piece that turned */
    turned?: (statement: Statement) => Statement;
}

function standing(entities: readonly EntityRecord[], data: EditData): Standing {
    const on_grid = entities.map(standingOf);
    return { entities: new Map(on_grid.map(entity => [entity.entity_number, entity])), world: worldOf(on_grid, data) };
}

/** The build with its lists that name entities: without those that are gone, and with the wires between two copies */
function withCarriedLists(build: StoredBuild, isThere: (entity_number: number) => boolean, original_of: ReadonlyMap<number, number>): StoredBuild {
    const { kept } = keepReferences(build, isThere);
    const copy_of = new Map([...original_of].map(([copy, original]) => [original, copy]));
    const copied = (build.wires ?? []).flatMap(([from, from_connector, to, to_connector]): NonNullable<BuildHead["wires"]> => {
        const [first, second] = [copy_of.get(from), copy_of.get(to)];
        return first === undefined || second === undefined ? [] : [[first, from_connector, second, to_connector]];
    });
    const lists = { ...kept, ...(copied.length > 0 && { wires: [...kept.wires ?? [], ...copied] }) };
    // a list that was empty before stays
    const emptied = (["wires", "stock_connections", "schedules"] as const).filter(key => lists[key]?.length === 0 && build[key]!.length > 0);
    return withFields(lists, {
        ...Object.fromEntries(emptied.map(key => [key, undefined])),
        ...(lists.blueprint_rest !== undefined && isEmpty(lists.blueprint_rest) && { blueprint_rest: undefined }),
    });
}

export function editedBuild(build: StoredBuild, data: EditData, { entities, placed = [], original_of = new Map(), checked = [], turned }: EntityChange): EditOutcome {
    const [before, after] = [standing(build.entities, data), standing(entities, data)];
    const problem = roomProblem(before, after, [...checked], original_of, data);
    if (problem !== undefined) return problem;

    const isThere = (entity_number: number) => after.entities.has(entity_number);
    const belt_change = { before: before.world, after: after.world, original_of, turned };
    const { statements, belt_notices } = carriedStatements(statementsIn(build.entities), belt_change);
    const keepsNumber = keptBeltNumbers(beltNumbersOf(build.entities), belt_change);
    const numbered = beltNumbersOf(entities);
    const has_gone = [...recordsByNumber(build).keys()].some(number => !isThere(number));
    const carried = has_gone || original_of.size > 0 ? withCarriedLists(build, isThere, original_of) : build;
    const chosen = build.section?.entities ?? [];
    const left = chosen.filter(isThere);
    const section_lost = chosen.length > 0 && left.length === 0;
    return {
        kind: "edited",
        build: {
            ...(chosen.length === left.length ? carried : withFields(carried, { section: section_lost ? undefined : { ...carried.section, entities: left } })),
            entities: withStatements(entities, statements)
                .map(record => record.entity_number in numbered && !keepsNumber(record.entity_number) ? withFields(record, { number: undefined }) : record),
        },
        placed: [...placed],
        belt_notices,
        ...(section_lost && { section_lost: true as const }),
    };
}
