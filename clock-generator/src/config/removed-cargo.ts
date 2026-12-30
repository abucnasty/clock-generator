import type { InserterConfig } from "./schema-entities";

/**
 * Why the cargo of a rocket silo cannot be taken out continuously, or null where it can: an inserter would find nothing in
 * the silo, and the simulator has no belt pickup into something that never fills.
 */
export function removedCargoProblem(inserters: readonly Pick<InserterConfig, "source" | "sink">[], silo: number): string | null {
    const isSilo = (end: { type: string; id: number }) => end.type === "chest" && end.id === silo;
    const instead = "Turn off continuous cargo removal for this rocket silo.";
    if (inserters.some(({ source }) => isSilo(source))) return `An inserter takes items out of rocket silo ${silo}, so nothing else can take its cargo out. ${instead}`;
    if (inserters.some(({ source, sink }) => source.type === "belt" && isSilo(sink))) {
        return `An inserter puts items from a belt into rocket silo ${silo}. Its cargo cannot be taken out continuously yet. ${instead}`;
    }
    return null;
}
