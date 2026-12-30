/** What a page puts into its build from a read of it: the numbers, and the units of the chosen section */
import type { ImportList, ImportUnit } from "../../import/outcome";
import { worldOf } from "../../import/world";
import type { StoredNumbers } from "../numbers";
import type { LayoutBuild } from "../schema";
import { entitiesByNumber, entitiesOf } from "./blueprint";
import { keptBeltNumbers } from "./carried-belts";
import type { EditData } from "./types";

/**
 * The build with the numbers of a read of an earlier state of it, for each entity that is there and has none yet in that list. So
 * a late answer changes no number that a user saw. `was_read` is the build that was read: a belt piece that left its belt since
 * does not take the number along.
 */
export function withNumbers(build: LayoutBuild, numbers: StoredNumbers, was_read: LayoutBuild, data: EditData): LayoutBuild {
    const present = entitiesByNumber(build);
    const isKept = keptBeltNumbers(numbers.belts, { before: worldOf(entitiesOf(was_read), data), after: worldOf(entitiesOf(build), data) });
    const lists = Object.entries(numbers) as [ImportList, Readonly<Record<number, number>>][];
    const filled = lists.map(([list, table]) => {
        const stored = build.numbers?.[list] ?? {};
        // the reader leaves a number with the lowest entity that has it: a piece that left its belt must not take the number along
        const holders = new Map<number, number>();
        for (const [entity, number] of Object.entries(stored)) holders.set(number, Math.min(holders.get(number) ?? Infinity, Number(entity)));
        const late = Object.entries(table).filter(([entity, number]) =>
            present.has(Number(entity)) && stored[Number(entity)] === undefined && !(Number(entity) < (holders.get(number) ?? 0)) && (list !== "belts" || isKept(Number(entity))));
        return [list, { ...stored, ...Object.fromEntries(late) }] as const;
    });
    return { ...build, numbers: { ...build.numbers, ...Object.fromEntries(filled) } };
}

/**
 * The build whose section names every entity of each unit that it names one of. The meaning stays the same, and when an edit
 * removes one of them, the rest of the unit stays chosen. `units` are those of the read.
 */
export function withWholeSection(build: LayoutBuild, units: readonly ImportUnit[]): LayoutBuild {
    const { section } = build;
    if (section?.entities === undefined || section.entities.length === 0) return build;
    const named = new Set(section.entities);
    for (const { machines, drills, chests, inserters } of units) {
        const unit = [...machines, ...drills, ...chests, ...inserters];
        if (unit.some(number => section.entities!.includes(number))) for (const number of unit) named.add(number);
    }
    return { ...build, section: { ...section, entities: [...named].sort((a, b) => a - b) } };
}
