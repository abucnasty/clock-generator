import { configForSimulator } from "./core-config";
import type { Config } from "../../config";
import { encodeCorpus } from "./run-corpus";
import { backendOwner, currentRunBackend, type RunBackend } from "./run-backend";
import { feedTheLoops } from "./core-result";
import type { ConfigValidation } from "./validate-config";
import { FluidModelError } from "../../config/fluid-topology";

export class SimulatorExecutionError extends Error {
    /** Native jobs report a lost handle or a panic in the same envelope as a build refusal. */
    static fromRefusal(reason: string, panic: unknown): SimulatorExecutionError | undefined {
        return panic === true || /^no job /.test(reason) ? new SimulatorExecutionError(reason) : undefined;
    }
}

/**
 * Whether a refusal of the simulator names a case that it does not run yet: its text says "not ported". That is a feature
 * the generator does not have, not a fault of the build.
 */
export function isMissingFeature(message: string): boolean {
    return message.includes("not ported");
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
export function prepareOnlyRequestOf(config: Config, every_lane_dead_end: boolean, plan = false, short_period = false): { text: string; live: string[] } {
    const config_made = encodeCorpus(configForSimulator(config));
    const options_made = encodeCorpus(every_lane_dead_end ? { every_lane_dead_end: true } : plan ? { plan: true, ...(short_period && { short_period }) } : {});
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

/** Check uses the same fluid cycle and transfer arithmetic as a generation. */
export function coreFluidCheck(config: Config): ConfigValidation {
    const { plan } = preparedAnswer(config, false, true);
    if (plan === null || typeof plan !== "object") throw malformed();
    if ("refused" in plan && typeof plan.refused === "string") {
        throw FluidModelError.fromRefusal(plan.refused) ?? new Error(plan.refused);
    }
    if (!("transfer_plan" in plan && "used_lcm" in plan && "output_swings_per_cycle" in plan
        && "cycle_ticks" in plan && "window_cycle_ticks" in plan)) throw malformed();
    return { ...plan, counts: "made" } as ConfigValidation;
}

export function coreShortPeriodPlan(config: Config): { swings: number; divisor: number | null } | null {
    const { plan } = preparedAnswer(config, false, true, true);
    if (plan === null || typeof plan !== "object" || !("short_period" in plan)) return null;
    const short = plan.short_period;
    if (short === null || typeof short !== "object" || !("swings" in short) || !countOf(short.swings)
        || !("divisor" in short) || (short.divisor !== null && !countOf(short.divisor))) throw malformed();
    return { swings: short.swings, divisor: short.divisor };
}

function preparedAnswer(config: Config, every_lane_dead_end: boolean, plan: boolean, short_period = false): CorePrepared & { plan?: unknown } {
    const to = currentRunBackend();
    if (to === undefined) throw new SimulatorExecutionError("The simulator is not initialized for Check.");
    const request = prepareOnlyRequestOf(config, every_lane_dead_end, plan, short_period);
    if (request.live.length > 0) throw new SimulatorExecutionError(`Cannot send live values to the simulator: ${request.live.join(", ")}`);
    let counts = counted.get(backendOwner(to));
    if (counts === undefined) counted.set(backendOwner(to), counts = { asked: 0, answered: 0, core_ms: 0 });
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
        throw SimulatorExecutionError.fromRefusal(answer.refused, "panic" in answer && answer.panic)
            ?? FluidModelError.fromRefusal(answer.refused) ?? new Error(answer.refused);
    }
    if (answer.ok !== true || !("kind" in answer) || answer.kind !== "prepare_only" ||
        !("ticks" in answer) || !countOf(answer.ticks) || !("crafts" in answer) ||
        !Array.isArray(answer.crafts) || !answer.crafts.every(craftOf)) throw malformed();
    feedTheLoops({ prepare: answer.ticks });
    counts.answered++;
    return { crafts: answer.crafts, ticks: answer.ticks, ...("plan" in answer && { plan: answer.plan }) };
}

const malformed = () => new SimulatorExecutionError("The simulator returned a malformed prepare_only answer.");
const countOf = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const craftOf = (value: unknown): value is [string, number] =>
    Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && countOf(value[1]);
