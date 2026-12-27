import { configForSimulator } from "./core-config";
import { readReply } from "./dispatch-counts";
import type { Config } from "../../config";
import { encodeCorpus } from "./run-corpus";
import { backendOwner, currentRunBackend, SimulatorExecutionError, type RunBackend } from "./run-backend";
import { feedTheLoops } from "./core-result";
import type { ConfigValidation } from "./validate-config";
import { FluidModelError } from "../../config/fluid-topology";
import { filledSiloError } from "./filled-silo";

/**
 * Whether a refusal of the simulator names a case that it does not run yet: its text says "not ported", or it is
 * written for the user. That is a feature the generator does not have, not a fault of the build.
 */
export function isMissingFeature(message: string): boolean {
    return message.includes("not ported") || saysCannotClockYet(message);
}

/**
 * Whether a refusal of the simulator is in words for the user: results too slow for whole hands (`results_too_slow` in
 * the core's plan.rs), or placed into a chest that cannot take them (build/mod.rs)
 */
function saysCannotClockYet(message: string): boolean {
    return message.endsWith("The clock generator cannot clock that yet.");
}

/** The core's prepare: each machine's crafts by id, in the registry's order, and the ticks it ran */
export interface CorePrepared {
    crafts: [string, number][];
    ticks: number;
}

/** What the prepare-only requests of one installed backend came to */
export interface PrepareOnlyCounts {
    /** Requests sent to the core */
    asked: number;
    /** Successful native prepare responses */
    answered: number;
    core_ms: number;
}

const counted = new WeakMap<RunBackend, PrepareOnlyCounts>();

const now = (): number => (typeof performance === "undefined" ? Date.now() : performance.now());

/** Prepare counters for the current simulator session */
export function prepareOnlyCounts(): PrepareOnlyCounts | undefined {
    const to = currentRunBackend();
    const counts = to === undefined ? undefined : counted.get(backendOwner(to));
    return counts === undefined ? undefined : JSON.parse(JSON.stringify(counts)) as PrepareOnlyCounts;
}

/** The request of the prepare of `config` alone, as the core takes it; with every lane a dead end where asked */
export function prepareOnlyRequestOf(config: Config, every_lane_dead_end: boolean, plan = false): { text: string; live: string[] } {
    const config_made = encodeCorpus(configForSimulator(config));
    const options_made = encodeCorpus(every_lane_dead_end ? { every_lane_dead_end: true } : plan ? { plan: true } : {});
    return {
        text: JSON.stringify({ kind: "prepare_only", config: config_made.text, options: options_made.text }),
        live: [...config_made.live, ...options_made.live],
    };
}

/** Prepare the build and read each machine's craft count in registry order. */
export function corePrepare(config: Config, every_lane_dead_end: boolean): CorePrepared {
    const answer = preparedAnswer(config, every_lane_dead_end, false);
    return { crafts: answer.crafts, ticks: answer.ticks };
}

/**
 * Asks the simulator to plan a build whose target counts an item destroyed, as a generation does first, and throws its
 * refusal of the build or of the plan where that is in words for the user. The plan is arithmetic: nothing is prepared.
 * Every other refusal is left to the generation.
 */
export function assertCanClock(config: Config): void {
    const { answer, counts } = askPrepare(config, false, true);
    let refused = answer.refused;
    if (answer.ok === true) {
        if (answer.plan === null || typeof answer.plan !== "object") throw malformed();
        counts.answered++;
        refused = "refused" in answer.plan ? answer.plan.refused : undefined;
    }
    if (typeof refused === "string" && saysCannotClockYet(refused)) throw new Error(refused);
}

/** Check uses the same fluid cycle and transfer arithmetic as a generation. */
export function coreFluidCheck(config: Config): ConfigValidation {
    const { plan } = preparedAnswer(config, false, true);
    if (plan === null || typeof plan !== "object") throw malformed();
    if ("refused" in plan && typeof plan.refused === "string") {
        throw FluidModelError.fromRefusal(plan.refused) ?? filledSiloError(plan.refused) ?? new Error(plan.refused);
    }
    if (!("transfer_plan" in plan && "used_lcm" in plan && "output_swings_per_cycle" in plan
        && "cycle_ticks" in plan && "window_cycle_ticks" in plan)) throw malformed();
    return { ...plan, counts: "made" } as ConfigValidation;
}

interface PrepareAnswer { ok: unknown; refused?: unknown; kind?: unknown; ticks?: unknown; crafts?: unknown; plan?: unknown }

/** Sends one prepare-only request. Throws where the simulator itself failed; a refusal of the build is in the answer. */
function askPrepare(config: Config, every_lane_dead_end: boolean, plan: boolean): { answer: PrepareAnswer; counts: PrepareOnlyCounts } {
    const to = currentRunBackend();
    if (to === undefined) throw new SimulatorExecutionError("The simulator is not initialized for Check.");
    const request = prepareOnlyRequestOf(config, every_lane_dead_end, plan);
    if (request.live.length > 0) throw new SimulatorExecutionError(`Cannot send live values to the simulator: ${request.live.join(", ")}`);
    let counts = counted.get(backendOwner(to));
    if (counts === undefined) counted.set(backendOwner(to), counts = { asked: 0, answered: 0, core_ms: 0 });
    counts.asked++;
    const started = now();
    let answer: unknown;
    try {
        answer = readReply(to.core, request.text);
    } catch (error) {
        throw new SimulatorExecutionError(`The simulator prepare failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
        counts.core_ms += now() - started;
    }
    if (answer === null || typeof answer !== "object" || !("ok" in answer)) throw malformed();
    if (answer.ok === false && "refused" in answer && typeof answer.refused === "string") {
        const failure = SimulatorExecutionError.fromRefusal(answer.refused, "panic" in answer && answer.panic);
        if (failure !== undefined) throw failure;
    } else if (answer.ok !== true || !("kind" in answer) || answer.kind !== "prepare_only") {
        throw malformed();
    }
    return { answer, counts };
}

function preparedAnswer(config: Config, every_lane_dead_end: boolean, plan: boolean): CorePrepared & { plan?: unknown } {
    const { answer, counts } = askPrepare(config, every_lane_dead_end, plan);
    if (typeof answer.refused === "string") throw FluidModelError.fromRefusal(answer.refused) ?? filledSiloError(answer.refused) ?? new Error(answer.refused);
    if (!countOf(answer.ticks) || !Array.isArray(answer.crafts) || !answer.crafts.every(craftOf)) throw malformed();
    feedTheLoops({ prepare: answer.ticks });
    counts.answered++;
    return { crafts: answer.crafts, ticks: answer.ticks, ...("plan" in answer && { plan: answer.plan }) };
}

const malformed = () => new SimulatorExecutionError("The simulator returned a malformed prepare_only answer.");
const countOf = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const craftOf = (value: unknown): value is [string, number] =>
    Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && countOf(value[1]);
