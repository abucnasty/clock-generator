/** What a page puts into its build from a read of it, beside the table of numbers: the units of the chosen section */
import type { ImportUnit } from "../../import/outcome";
import type { LayoutBuild } from "../schema";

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
