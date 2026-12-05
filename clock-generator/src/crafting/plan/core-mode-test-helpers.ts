import { installRunBackend } from "./run-backend";
import { PROVEN_CORE_PARTS, setExactRuns, setMergedParts, setPlanningRuns } from "./core-result";

/**
 * The error `work` throws with a run backend installed in core mode with the proven parts (`PROVEN_CORE_PARTS`: exact and
 * planning runs and the merged parts asked of the core, as the blast installs them), whose core refuses every request, and
 * what the core was asked before it: a config the TypeScript run refuses is refused before the core is asked anything, by
 * the same error.
 */
export function thrownInCoreMode(work: () => unknown): { error: unknown; asked: string[] } {
    const asked: string[] = [];
    installRunBackend({ mode: "core", log: () => { }, core: { run: request => {
        asked.push(request);
        return JSON.stringify({ ok: false, refused: "test: a core that answers nothing", panic: false });
    } } });
    const planning = setPlanningRuns(PROVEN_CORE_PARTS.planning);
    const exact = setExactRuns(PROVEN_CORE_PARTS.exact);
    const merged = setMergedParts(PROVEN_CORE_PARTS.merged);
    try {
        work();
    } catch (error) {
        return { error, asked };
    } finally {
        setMergedParts(merged);
        setExactRuns(exact);
        setPlanningRuns(planning);
        installRunBackend(undefined);
    }
    throw new Error("nothing was thrown in core mode");
}
