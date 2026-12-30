/**
 * The ids of a build that was read before. `idsOf` counts from 1 in the order of the entity numbers and leaves out what waits
 * for an answer. A saved build has one table with the number of everything that can be a row, made before the import asks
 * anything: this puts it on the rows and on what the questions name. The rows keep their order. Pure.
 */
import type { BuildIds, EndId } from "./ids";
import type { ImportNumbers } from "./outcome";
import type { Places } from "./question-layout";

const LIST_OF = { machine: "machines", belt: "belts", chest: "chests" } as const;

/** The ids with the numbers of the table and every reference to them. As given without `numbers`. */
export function withRowNumbers(ids: BuildIds, numbers: ImportNumbers | undefined): BuildIds {
    if (numbers === undefined) return ids;
    const entity_of = {
        machine: new Map(ids.machines.map(row => [row.id, row.entity_number])),
        belt: new Map(ids.belts.map(row => [row.id, row.first_line])),
        chest: new Map(ids.chests.map(row => [row.id, row.entity_number])),
    };
    const end = <End extends EndId>(target: End): End => ({ ...target, id: numbers[LIST_OF[target.type]][entity_of[target.type].get(target.id)!] });
    return {
        ...ids,
        machines: ids.machines.map(row => ({ ...row, id: numbers.machines[row.entity_number], result_target: row.result_target && end(row.result_target) })),
        belts: ids.belts.map(row => ({ ...row, id: numbers.belts[row.first_line] })),
        chests: ids.chests.map(row => ({ ...row, id: numbers.chests[row.entity_number] })),
        drills: ids.drills.map(row => ({ ...row, id: numbers.drills[row.entity_number], target: end(row.target) })),
        inserters: ids.inserters.map(row => ({ ...row, id: numbers.inserters[row.entity_number], source: end(row.source), sink: end(row.sink) })),
        lines: ids.lines.map(line => line.belt === null ? line : { ...line, belt: numbers.belts[line.line] }),
    };
}

/** The places with the numbers of the table, so that a question calls a belt or a drill by the number that its row has */
export function withPlaceNumbers(places: Places, { belts, drills }: ImportNumbers): Places {
    const numbered = (of: ReadonlyMap<number, number>, table: ImportNumbers["belts"]) => new Map([...of.keys()].map(key => [key, table[key]]));
    return { ...places, belt_places: numbered(places.belt_places, belts), drill_places: numbered(places.drill_places, drills) };
}
