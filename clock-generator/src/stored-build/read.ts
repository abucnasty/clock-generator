/** The reader of a build that is saved as records: the checks of the records, and then the rows of the build */
import { readBuild, type TypeOf } from "../build/build";
import type { FactorioData } from "../data/factorio-data-types";
import { own } from "../import/assemble-data";
import { readRecords, type LayoutBuildOutcome } from "../layout-build/read";

export const typesIn = (data: FactorioData): TypeOf => prototype => own(data.entity_footprint, prototype)?.type;

/** The rows, questions and configuration of a build of records, or why there are none. It takes any value and never throws. */
export function readStoredBuild(value: unknown, data: FactorioData): LayoutBuildOutcome {
    try {
        const read = readBuild(value, typesIn(data));
        if (read.kind === "refused") return read;
        const outcome = readRecords(read.build, data);
        const given = (value as { entities: readonly { kind: unknown }[] }).entities;
        const lifted = read.build.entities.filter(({ kind }, index) => kind !== given[index].kind);
        return outcome.kind !== "read" || lifted.length === 0 ? outcome : { ...outcome, lifted };
    } catch {
        // data nested deeper than the checks can follow
        return { kind: "refused", reason: "The build cannot be read." };
    }
}
