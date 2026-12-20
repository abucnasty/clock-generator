/**
 * What an import decides from the client's explicit answers: the lists it replaces, whether the setpoint is the client's
 * target or the base's, and the research block it writes. It reads no rows beyond their ids and invents no target: a
 * target selected but not supplied is a request for input. The client keeps row identities and builds the rows.
 * Type imports only, so the light entry (light/index.ts) stays small.
 */
import type { ResearchBlock } from "../config/research-block";
import type { ImportList } from "./outcome";

/** The lists of a configuration an import can replace, in the order an import writes them */
export const IMPORT_LISTS = ["machines", "drills", "inserters", "belts", "chests"] as const satisfies readonly ImportList[];

/** The lists the client selects to replace, and whether it writes the setpoint */
export interface ImportSelections extends Record<ImportList, boolean> { target: boolean }

/**
 * `selected-parts`: a selected list the paste has no rows of is kept (an ordinary paste). `complete-candidate`: the
 * paste supplies complete lists, and an empty list replaces a selected one (an explicit split).
 */
export type ImportPolicy = "selected-parts" | "complete-candidate";

/** The rows a paste offers in each list, by id; an inserter without an id has none here */
type ImportRowIds = Record<ImportList, readonly { id?: number }[]>;

interface ImportAnswers {
    selections: ImportSelections;
    policy?: ImportPolicy;
    incoming: ImportRowIds;
    /** The client supplies a target setpoint */
    target_supplied: boolean;
    /** The research block of the blueprint the rows came from; absent where they came from no blueprint */
    research?: ResearchBlock;
}

interface ImportReady {
    kind: "ready";
    replaced: Record<ImportList, boolean>;
    setpoint: "target" | "base";
    /** The block to write, or the base's kept, or the base's removed: a block describes only rows a blueprint gave */
    research: ResearchBlock | "keep" | "clear";
}

/** A selected answer is missing; `without` is the decision if the client leaves that selection out */
interface ImportInputRequest {
    kind: "input";
    missing: "target";
    without: ImportReady;
}

/** The lists an import replaces */
export function importReplaces(incoming: ImportRowIds, selections: ImportSelections, policy: ImportPolicy = "selected-parts"): Record<ImportList, boolean> {
    const replaces = (list: ImportList) => selections[list] && (incoming[list].length > 0 || policy === "complete-candidate");
    return { machines: replaces("machines"), drills: replaces("drills"), inserters: replaces("inserters"), belts: replaces("belts"), chests: replaces("chests") };
}

/** The research block an import writes: its base names only the rows the import writes. Null where it writes none of them */
function researchOfImport(block: ResearchBlock, incoming: ImportRowIds, replaced: Record<ImportList, boolean>): ResearchBlock | null {
    const ids = (list: ImportList) => new Set<number | undefined>(replaced[list] ? incoming[list].map(row => row.id) : []);
    const [machines, drills, inserters, belts, chests] = IMPORT_LISTS.map(ids);
    if (machines.size + drills.size + inserters.size + belts.size + chests.size === 0) return null;
    return {
        ...block,
        base: {
            machines: block.base.machines.filter(row => machines.has(row.id)),
            drills: block.base.drills.filter(row => drills.has(row.id)),
            silos: block.base.silos.filter(row => chests.has(row.id)),
            inserters: block.base.inserters.filter(row => inserters.has(row.id)),
            belts: block.base.belts.filter(row => belts.has(row.id)),
        },
    };
}

/** The import's decision from the client's answers, or a request for the answer it is missing */
export function configurationFromImport({ selections, policy, incoming, target_supplied, research }: ImportAnswers): ImportReady | ImportInputRequest {
    const replaced = importReplaces(incoming, selections, policy);
    const written = research === undefined ? null : researchOfImport(research, incoming, replaced);
    const ready = (setpoint: ImportReady["setpoint"]): ImportReady => ({ kind: "ready", replaced, setpoint,
        research: written ?? (research === undefined && IMPORT_LISTS.some(list => replaced[list]) ? "clear" : "keep") });
    if (selections.target && !target_supplied) return { kind: "input", missing: "target", without: ready("base") };
    return ready(selections.target ? "target" : "base");
}
