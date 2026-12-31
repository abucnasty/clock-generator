/** The build with other entities in its blueprint, and all that refers to them brought along: each edit of the entities ends here */
import type { Statement } from "../../build/edits/belt-statements";
import { carriedStatements, keptBeltNumbers, type BeltChange } from "../../build/edits/carried-belts";
import { roomProblem, type Standing } from "../../build/edits/room";
import { withFields } from "../../build/edits/standing";
import type { BeltNotice, EditData } from "../../build/edits/types";
import { keptReferences } from "../../import/blueprint-references";
import { worldOf } from "../../import/world";
import type { LayoutBuild } from "../schema";
import { statementsOf, tableOf, type BeltTable } from "./belt-statements";
import { entitiesByNumber, entitiesOf, type RawEntity } from "./blueprint";
import type { EditOutcome } from "./types";

export interface EntityChange {
    /** All entities of the blueprint after the edit. One that the edit does not touch is the same object. */
    entities: readonly RawEntity[];
    placed?: readonly number[];
    /** The entity that each copy is of */
    original_of?: ReadonlyMap<number, number>;
    /** The entities that the edit placed, moved, turned, copied or gave another name */
    checked?: Iterable<number>;
    /** What becomes of a statement for a belt on a piece that turned */
    turned?: (statement: Statement) => Statement;
}

type Table<Value> = Readonly<Record<number, Value>>;

/** The entries that are kept. A table that gets empty is left out. */
function keptEntries<Value>(table: Table<Value> | undefined, isKept: (entity_number: number) => boolean): Record<number, Value> | undefined {
    const entries = Object.entries(table ?? {});
    const kept = entries.filter(([entity]) => isKept(Number(entity)));
    return kept.length === entries.length ? table : kept.length === 0 ? undefined : Object.fromEntries(kept);
}

/** The numbers without those of the belt pieces that lost theirs */
export function withBeltNumbers(numbers: LayoutBuild["numbers"], isKept: (piece: number) => boolean): LayoutBuild["numbers"] {
    return numbers && orNone(withFields(numbers, { belts: keptEntries(numbers.belts, isKept) }));
}

/** The entries that are kept, and those of the copies */
function carriedEntries<Value>(table: Table<Value> | undefined, isKept: (entity_number: number) => boolean, original_of: ReadonlyMap<number, number>): Record<number, Value> | undefined {
    const copied = [...original_of].flatMap(([copy, original]) => table?.[original] === undefined ? [] : [[copy, table[original]] as const]);
    const kept = keptEntries(table, isKept);
    return copied.length === 0 ? kept : { ...kept, ...Object.fromEntries(copied) };
}

/** The object, undefined when none of its fields is left */
export const orNone = <Value extends object>(value: Value): Value | undefined => Object.values(value).every(field => field === undefined) ? undefined : value;

/** The lists of the blueprint that name entities: without those that are gone, and with the wires between two copies */
function carriedReferences({ blueprint }: LayoutBuild, isKept: (entity_number: number) => boolean, original_of: ReadonlyMap<number, number>): Record<string, unknown> {
    const kept = Object.entries(keptReferences(blueprint, entity_number => isKept(entity_number as number)));
    const copy_of = new Map([...original_of].map(([copy, original]) => [original, copy]));
    const wires = (Array.isArray(blueprint.wires) ? blueprint.wires as unknown[] : []).flatMap(wire => {
        if (!Array.isArray(wire)) return [];
        const [from, to] = [copy_of.get(wire[0] as number), copy_of.get(wire[2] as number)];
        return from === undefined || to === undefined ? [] : [[from, wire[1] as unknown, to, ...wire.slice(3) as unknown[]]];
    });
    // a list that was empty before stays
    return Object.fromEntries(kept.map(([key, list]) => {
        const all = key === "wires" ? [...list, ...wires] : list;
        return [key, all.length === 0 && (blueprint[key] as unknown[]).length > 0 ? undefined : all];
    }));
}

/** The belt additions after an edit */
function carriedBelts(belts: BeltTable | undefined, change: BeltChange): { belts: BeltTable | undefined; belt_notices: BeltNotice[] } {
    if (belts === undefined || Object.keys(belts).length === 0) return { belts, belt_notices: [] };
    const { statements, belt_notices } = carriedStatements(statementsOf(belts), change);
    return { belts: tableOf(statements), belt_notices };
}

export function editedBuild(build: LayoutBuild, data: EditData, { entities, placed = [], original_of = new Map(), checked = [], turned }: EntityChange): EditOutcome {
    const standing = (of: LayoutBuild): Standing => ({ entities: entitiesByNumber(of), world: worldOf(entitiesOf(of), data) });
    const changed: LayoutBuild = { ...build, blueprint: { ...build.blueprint, entities } };
    const [before, after] = [standing(build), standing(changed)];
    const problem = roomProblem(before, after, [...checked], original_of, data);
    if (problem !== undefined) return problem;

    const isThere = (entity_number: number) => after.entities.has(entity_number);
    const has_gone = [...before.entities.keys()].some(number => !isThere(number));
    const belt_change = { before: before.world, after: after.world, original_of, turned };
    const { belts, belt_notices } = carriedBelts(build.additions?.belts, belt_change);
    const staysNumbered = keptBeltNumbers(build.numbers?.belts, belt_change);
    const numbers = build.numbers && Object.fromEntries(Object.entries(build.numbers).map(([list, table]) =>
        [list, keptEntries(table, number => isThere(number) && (list !== "belts" || staysNumbered(number)))])) as LayoutBuild["numbers"];
    const chosen = build.section?.entities ?? [];
    const left = chosen.filter(isThere);
    const section_lost = chosen.length > 0 && left.length === 0;
    return {
        kind: "edited",
        build: withFields(changed, {
            blueprint: has_gone || original_of.size > 0 ? withFields(changed.blueprint, carriedReferences(build, isThere, original_of)) : changed.blueprint,
            additions: build.additions && orNone(withFields(build.additions, { entities: carriedEntries(build.additions.entities, isThere, original_of), belts })),
            circuit_set: carriedEntries(build.circuit_set, isThere, original_of),
            numbers: numbers && orNone(withFields(numbers, numbers)),
            section: section_lost ? undefined : chosen.length === left.length ? build.section : { ...build.section, entities: left },
        }),
        placed: [...placed],
        belt_notices,
        ...(section_lost && { section_lost: true as const }),
    };
}
