import { configForSimulator } from "./core-config";
import { readReply } from "./dispatch-counts";
import type { Config } from "../../config";
import { encodeCorpus } from "./run-corpus";
import { backendOwner, currentRunBackend, SimulatorExecutionError, type RunBackend } from "./run-backend";
import { feedTheLoops } from "./core-result";
import { mirroredBudgetErrorOf, mirroredErrorOf } from "./core-result-stock";
import type { ConfigValidation } from "./validate-config";
import { FluidModelError } from "../../config/fluid-topology";
import { byProductWaitError } from "./by-product-wait";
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
 * the core's plan.rs), results placed into a chest that cannot take them (build/mod.rs), or an inserter with a Conditional
 * rule (contracts/config.rs)
 */
function saysCannotClockYet(message: string): boolean {
    return message.endsWith("The clock generator cannot clock that yet.");
}

/** The core's prepare: each machine's crafts by id, in the registry's order, and the ticks it ran */
export interface CorePrepared {
    crafts: [string, number][];
    ticks: number;
    /** Why a planning run refuses its plan, inserter clocks or controls, in the core's words; only where it was asked and does */
    controls_refused?: string;
}

/** What a prepare-only request asks besides the prepare (`PrepareOptions` in the core) */
interface PrepareAsks { every_lane_dead_end?: true; plan?: true; controls?: true; fractional_swings?: true }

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

/** The request of the prepare of `config` alone, as the core takes it */
export function prepareOnlyRequestOf(config: Config, asks: PrepareAsks): { text: string; live: string[] } {
    const config_made = encodeCorpus(configForSimulator(config));
    const options_made = encodeCorpus(asks);
    return {
        text: JSON.stringify({ kind: "prepare_only", config: config_made.text, options: options_made.text }),
        live: [...config_made.live, ...options_made.live],
    };
}

/** Prepare the build and read each machine's craft count in registry order; with `controls`, make a planning run's controls on it too. */
export function corePrepare(config: Config, every_lane_dead_end: boolean, controls: Pick<PrepareAsks, "controls" | "fractional_swings"> = {}): CorePrepared {
    return preparedAnswer(config, every_lane_dead_end ? { every_lane_dead_end } : controls);
}

/**
 * The core's refusal of a planning run in words for the user: the error that a generation shows where it has such words,
 * else one that names the entity, with the core's words as the cause
 */
export function planningRefusedError(refused: string): Error {
    const shown = mirroredErrorOf(refused) ?? mirroredBudgetErrorOf(refused, () => ({}));
    if (shown !== undefined) return shown;
    // a whole sentence that names no entity by its key is written for the user
    if (/^[A-Z].*\.$/.test(refused) && !/\b[a-z]+:\d/.test(refused)) return new Error(refused);
    const [, kind, number] = /\b(inserter|drill|machine):(\d+)/.exec(refused) ?? [];
    const says = kind === undefined ? "There is no plan for this build"
        : kind === "machine" ? `There is no plan for machine ${number}` : `The plan has no enable windows for ${kind} ${number}`;
    return new Error(`${says}. The clock generator cannot clock that yet.`, { cause: new Error(refused) });
}

/**
 * Asks the simulator to plan a build whose target counts an item destroyed, as a generation does first, and throws its
 * refusal where that is in words for the user. The plan is arithmetic: nothing is prepared. Returns any other refusal.
 */
export function assertCanClock(config: Config): string | undefined {
    const { answer, counts } = askPrepare(config, { controls: true });
    if (answer.ok === true) counts.answered++;
    const refused = answer.refused ?? answer.controls_refused;
    if (typeof refused !== "string") return undefined;
    if (saysCannotClockYet(refused)) throw new Error(refused);
    return refused;
}

/** Check uses the same fluid cycle and transfer arithmetic as a generation. */
export function coreFluidCheck(config: Config): ConfigValidation {
    const { plan } = preparedAnswer(config, { plan: true }, planningRefusedError);
    if (plan === null || typeof plan !== "object") throw malformed();
    if ("refused" in plan && typeof plan.refused === "string") {
        throw planningRefusedError(plan.refused);
    }
    if (!("transfer_plan" in plan && "used_lcm" in plan && "output_swings_per_cycle" in plan
        && "cycle_ticks" in plan && "window_cycle_ticks" in plan)) throw malformed();
    return { ...plan, counts: "made" } as ConfigValidation;
}

interface PrepareAnswer { ok: unknown; refused?: unknown; kind?: unknown; ticks?: unknown; crafts?: unknown; plan?: unknown; controls_refused?: unknown }

/** Sends one prepare-only request. Throws where the simulator itself failed; a refusal of the build is in the answer. */
function askPrepare(config: Config, asks: PrepareAsks): { answer: PrepareAnswer; counts: PrepareOnlyCounts } {
    const to = currentRunBackend();
    if (to === undefined) throw new SimulatorExecutionError("The simulator is not initialized for Check.");
    const request = prepareOnlyRequestOf(config, asks);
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

/** The refusal of the build or its preparation, as a generation shows it */
const preparationRefusedError = (refused: string): Error =>
    FluidModelError.fromRefusal(refused) ?? filledSiloError(refused) ?? byProductWaitError(refused) ?? new Error(refused);

function preparedAnswer(config: Config, asks: PrepareAsks, errorOf = preparationRefusedError): CorePrepared & { plan?: unknown } {
    const { answer, counts } = askPrepare(config, asks);
    if (typeof answer.refused === "string") throw errorOf(answer.refused);
    if (!countOf(answer.ticks) || !Array.isArray(answer.crafts) || !answer.crafts.every(craftOf)) throw malformed();
    feedTheLoops({ prepare: answer.ticks });
    counts.answered++;
    return { crafts: answer.crafts, ticks: answer.ticks, ...("plan" in answer && { plan: answer.plan }),
        ...(typeof answer.controls_refused === "string" && { controls_refused: answer.controls_refused }) };
}

const malformed = () => new SimulatorExecutionError("The simulator returned a malformed prepare_only answer.");
const countOf = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const craftOf = (value: unknown): value is [string, number] =>
    Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && countOf(value[1]);
