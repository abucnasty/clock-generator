/**
 * The ids of a build that was read before: each row keeps the number that a stored table gives it, so that "Inserter 5" stays
 * the same inserter when an entity comes or goes. `idsOf` counts from 1 in the order of the entity numbers; this puts the
 * stored numbers on its result, and completes the table from the rows. Pure and total.
 */
import type { BeltLine } from "./geometry-paths";
import type { BuildIds, EndId } from "./ids";
import type { ImportEntity, ImportList, ImportNumbers } from "./outcome";

type Table = Readonly<Record<number, number>>;

const LISTS: readonly ImportList[] = ["machines", "drills", "inserters", "belts", "chests"];
const LIST_OF = { machine: "machines", belt: "belts", chest: "chests" } as const;

const byNumber = (a: number, b: number) => a - b;
const entriesOf = (table: Table): [number, number][] => Object.entries(table).map(([entity, id]) => [Number(entity), id]);

/**
 * The number of each row by its id from `idsOf`. `rows` are in the order of the entity numbers, each with its entities: one,
 * or the pieces of a belt. A number that several rows have stays with the row of the lowest entity number that has it. A row
 * takes the lowest number that it keeps, and one that keeps none gets the next number after the highest.
 */
function storedNumbersOf(rows: readonly { id: number; entities: readonly number[] }[], table: Table): Map<number, number> {
    const row_of = new Map(rows.flatMap(({ id, entities }) => entities.map(entity => [entity, id] as const)));
    const owners = new Map<number, number>();
    for (const [entity, number] of entriesOf(table).sort(([a], [b]) => a - b)) {
        const row = row_of.get(entity);
        if (row !== undefined && !owners.has(number)) owners.set(number, row);
    }
    const kept = new Map<number, number>();
    for (const [number, row] of [...owners].sort(([a], [b]) => a - b)) if (!kept.has(row)) kept.set(row, number);
    let next = Math.max(0, ...Object.values(table)) + 1;
    return new Map(rows.map(({ id }) => [id, kept.get(id) ?? next++]));
}

/** The ids with their stored numbers and every reference to them, each list by its new ids. As given without `numbers`. */
export function withStoredNumbers(ids: BuildIds, numbers: ImportNumbers | undefined, lines: readonly BeltLine[]): BuildIds {
    if (numbers === undefined) return ids;
    const pieces_of = new Map(lines.map(line => [line.first, line.pieces]));
    const single = (list: Exclude<ImportList, "belts">) =>
        storedNumbersOf(ids[list].map(({ id, entity_number }) => ({ id, entities: [entity_number] })), numbers[list] ?? {});
    const number_of: Record<ImportList, Map<number, number>> = {
        machines: single("machines"), drills: single("drills"), inserters: single("inserters"), chests: single("chests"),
        belts: storedNumbersOf(ids.belts.map(belt => ({ id: belt.id, entities: belt.lines.flatMap(first => pieces_of.get(first) ?? [first]) })), numbers.belts ?? {}),
    };
    const numbered = <Row extends { id: number }>(list: ImportList, rows: readonly Row[]): Row[] =>
        rows.map(row => ({ ...row, id: number_of[list].get(row.id)! })).sort((a, b) => a.id - b.id);
    const end = <End extends EndId>(target: End): End => ({ ...target, id: number_of[LIST_OF[target.type]].get(target.id)! });
    return {
        ...ids,
        machines: numbered("machines", ids.machines.map(row => ({ ...row, result_target: row.result_target && end(row.result_target) }))),
        belts: numbered("belts", ids.belts),
        chests: numbered("chests", ids.chests),
        drills: numbered("drills", ids.drills.map(row => ({ ...row, target: end(row.target) }))),
        inserters: numbered("inserters", ids.inserters.map(row => ({ ...row, source: end(row.source), sink: end(row.sink) }))),
        lines: ids.lines.map(line => line.belt === null ? line : { ...line, belt: number_of.belts.get(line.belt)! }),
    };
}

/**
 * The table with the number of each row, each piece of a belt included. `entities` are all that the blueprint has: an entry of
 * another entity goes, and one of an entity that is in no row stays.
 */
export function completedNumbers(numbers: ImportNumbers, entities: readonly ImportEntity[]): Record<ImportList, Record<number, number>> {
    const present = new Set(entities.map(entity => entity.entity_number));
    const completed = Object.fromEntries(LISTS.map(list =>
        [list, Object.fromEntries(entriesOf(numbers[list] ?? {}).filter(([entity]) => present.has(entity)))])) as Record<ImportList, Record<number, number>>;
    for (const { entity_number, row } of entities) if (row !== undefined) completed[row.list][entity_number] = row.id;
    return completed;
}

/**
 * A completed table without the entries that no row has and whose number a row took: a cut can have rows that the whole paste
 * does not have, and they must not take the number of a row of the whole paste.
 */
export function withoutTakenNumbers(numbers: ImportNumbers, entities: readonly ImportEntity[]): ImportNumbers {
    const row_of = new Map(entities.flatMap(({ entity_number, row }) => row === undefined ? [] : [[entity_number, row] as const]));
    return Object.fromEntries(LISTS.map(list => {
        const table = numbers[list] ?? {};
        const taken = new Set(entriesOf(table).filter(([entity]) => row_of.get(entity)?.list === list).map(([, id]) => id));
        return [list, Object.fromEntries(entriesOf(table).filter(([entity, id]) => row_of.get(entity)?.list === list || !taken.has(id)))];
    }));
}

/** The numbers of the rows of a section, then the next free numbers for the rows that only the whole paste has */
export function numbersOfPaste(section: readonly ImportEntity[], whole: readonly ImportEntity[]): Record<ImportList, Record<number, number>> {
    const numbers = completedNumbers({}, section);
    const highest = Object.fromEntries(LISTS.map(list => [list, Math.max(0, ...Object.values(numbers[list]))])) as Record<ImportList, number>;
    // by list and id of the whole paste: every piece of a belt gets the number of the belt
    const given = new Map<string, number>();
    const rows = whole.flatMap(({ entity_number, row }) => row === undefined ? [] : [{ entity_number, row, key: `${row.list}:${row.id}` }])
        .sort((a, b) => byNumber(a.entity_number, b.entity_number));
    for (const { entity_number, row, key } of rows) {
        const number = numbers[row.list][entity_number];
        if (number !== undefined) given.set(key, number);
    }
    for (const { entity_number, row, key } of rows) {
        const number = given.get(key) ?? ++highest[row.list];
        given.set(key, number);
        numbers[row.list][entity_number] = number;
    }
    return numbers;
}
