import { configForSimulator } from "./core-config";
import type { Config } from "../../config";
import { encodeCorpus } from "./run-corpus";
import { coreModeBackend, type RunBackend } from "./run-backend";
import { feedTheLoops } from "./core-result";

export class SimulatorExecutionError extends Error {}

/** The core's prepare: each machine's crafts by id, in the registry's order, and the ticks it ran */
export interface CorePrepared {
    crafts: [string, number][];
    ticks: number;
}

/** What the prepare-only requests of one installed backend came to */
export interface PrepareOnlyCounts {
    /** Requests sent to the core */
    asked: number;
    /** Answered by the core: TypeScript made no prepare */
    answered: number;
    core_ms: number;
}

const counted = new WeakMap<RunBackend, PrepareOnlyCounts>();

const now = (): number => (typeof performance === "undefined" ? Date.now() : performance.now());

/** The counts of the backend installed now (undefined where none is installed in core mode) */
export function prepareOnlyCounts(): PrepareOnlyCounts | undefined {
    const to = coreModeBackend();
    const counts = to === undefined ? undefined : counted.get(to);
    return counts === undefined ? undefined : JSON.parse(JSON.stringify(counts)) as PrepareOnlyCounts;
}

/** The request of the prepare of `config` alone, as the core takes it; with every lane a dead end where asked */
export function prepareOnlyRequestOf(config: Config, every_lane_dead_end: boolean): { text: string; live: string[] } {
    const config_made = encodeCorpus(configForSimulator(config));
    const options_made = encodeCorpus(every_lane_dead_end ? { every_lane_dead_end: true } : {});
    return {
        text: JSON.stringify({ kind: "prepare_only", config: config_made.text, options: options_made.text }),
        live: [...config_made.live, ...options_made.live],
    };
}

/** Prepare the build and read each machine's craft count in registry order. */
export function corePrepare(config: Config, every_lane_dead_end: boolean): CorePrepared {
    const to = coreModeBackend();
    if (to === undefined) throw new SimulatorExecutionError("The simulator is not initialized for Check.");
    const request = prepareOnlyRequestOf(config, every_lane_dead_end);
    if (request.live.length > 0) throw new SimulatorExecutionError(`Cannot send live values to the simulator: ${request.live.join(", ")}`);
    let counts = counted.get(to);
    if (counts === undefined) counted.set(to, counts = { asked: 0, answered: 0, core_ms: 0 });
    counts.asked++;
    const started = now();
    let answer: unknown;
    try {
        answer = JSON.parse(to.core.run(request.text));
    } catch (error) {
        throw new SimulatorExecutionError(`The simulator prepare failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
        counts.core_ms += now() - started;
    }
    if (answer === null || typeof answer !== "object" || !("ok" in answer)) throw malformed();
    if (answer.ok === false && "refused" in answer && typeof answer.refused === "string") {
        if ("panic" in answer && answer.panic === true) throw new SimulatorExecutionError(answer.refused);
        throw new Error(answer.refused);
    }
    if (answer.ok !== true || !("kind" in answer) || answer.kind !== "prepare_only" ||
        !("ticks" in answer) || !countOf(answer.ticks) || !("crafts" in answer) ||
        !Array.isArray(answer.crafts) || !answer.crafts.every(craftOf)) throw malformed();
    feedTheLoops({ prepare: answer.ticks });
    counts.answered++;
    to.log({ kind: "prepare_only", core: true, ticks: answer.ticks, every_lane_dead_end });
    return { crafts: answer.crafts, ticks: answer.ticks };
}

const malformed = () => new SimulatorExecutionError("The simulator returned a malformed prepare_only answer.");
const countOf = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const craftOf = (value: unknown): value is [string, number] =>
    Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && countOf(value[1]);
