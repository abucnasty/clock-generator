import { assertInserterInScope, beltPickupSinkRefusal, insertersScopeProblem, siloDropRefusals, type SiloDropRefusal } from "./inserter-scope";
import { pickupCaptureProblem, pickupOutOfScopeProblem } from "./pickup-capture";

/**
 * Why the clock generator refuses an inserter of a build, and which inserters, by their ids in the build. `capture`: the
 * pickup capture of one inserter; `scope`: the refusal of what is out of scope, which a whole build's refusal can make for
 * several inserters at once. The refusal of a machine or a drill names no inserter: `entity` says which one it is.
 */
export interface PasteRefusal {
    inserter_ids: number[];
    entity?: SiloDropRefusal["entity"];
    text: string;
    kind: "capture" | "scope";
}

type RefusedBuild = Parameters<typeof insertersScopeProblem>[0];

/** The rows, by id, that a refusal of the import itself is about */
export interface RefusedRows {
    inserters: readonly number[];
    drills: readonly number[];
}

/**
 * The clock generator's refusals of a build, before it is made: first what drops straight into a rocket silo and is not run
 * (`siloDropRefusals`), then each inserter whose belt pickup capture is refused, in the build's order, then at most one refusal of an
 * inserter that is out of scope. That one is the whole build's refusal of belt pickups that drop where a belt pickup cannot,
 * where there is one, else the first inserter with no capture refusal that is out of scope (as `insertersScopeProblem`
 * finds it). An empty list where the build is in scope. The rows of `already_refused` are said by the import for where they
 * drop, so only a refused pickup capture is given for them.
 */
export function pasteRefusals(config: RefusedBuild, already_refused: RefusedRows = { inserters: [], drills: [] }): PasteRefusal[] {
    const causes: PasteRefusal[] = siloDropRefusals(config)
        .filter(({ entity }) => entity.kind !== "drill" || !already_refused.drills.includes(entity.id))
        .map(refusal => ({ inserter_ids: [], ...refusal, kind: "scope" }));
    const captured = new Set<number>();
    config.inserters.forEach((inserter, index) => {
        const problem = pickupCaptureProblem(inserter.source);
        if (problem === null) return;
        const id = inserter.id ?? index + 1;
        captured.add(id);
        causes.push({ inserter_ids: [id], text: problem, kind: "capture" });
    });
    // each keeps its number, which the refusals name it by
    const inserters = config.inserters.map((inserter, index) => ({ ...inserter, id: inserter.id ?? index + 1 }));
    const scope = scopeRefusal({ ...config, inserters: inserters.filter(({ id }) => !already_refused.inserters.includes(id)) }, captured);
    return scope === null ? causes : [...causes, scope];
}

/** The one refusal of what is out of scope, skipping the inserters already refused for their capture */
function scopeRefusal(config: RefusedBuild, captured: ReadonlySet<number>): PasteRefusal | null {
    const sink = beltPickupSinkRefusal(config);
    if (sink !== null) return { inserter_ids: [...sink.inserter_ids], text: sink.message, kind: "scope" };
    for (const [index, inserter] of config.inserters.entries()) {
        const id = inserter.id ?? index + 1;
        if (captured.has(id)) continue;
        const prefix = `Inserter ${id}: `;
        try {
            const problem = pickupOutOfScopeProblem(inserter.source);
            if (problem !== null) return { inserter_ids: [id], text: `${prefix}${problem}`, kind: "scope" };
            assertInserterInScope(id, inserter, config);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return { inserter_ids: [id], text: message.startsWith(prefix) ? message : `${prefix}${message}`, kind: "scope" };
        }
    }
    return null;
}
