/**
 * The prepare step alone, asked of the core where a run backend is installed in core mode (run-backend.ts): the Check
 * (`validateConfig`) and `craftsWithBackpressure` read only the crafts each machine made in the prepare (`PreparedCrafts`),
 * and the planner makes the rest from the config's entities. The request is the core's kind "prepare only":
 * `{"kind": "prepare_only", "config": <config codec text>, "options": <options codec text>}`, its answer `{ok, kind, ticks,
 * crafts: [[machine id, crafts], ...]}`. Its ticks go to an open ledger as TypeScript's prepare step would count them.
 *
 * A refusal, a panic, a call that throws and a config with a live member leave the prepare to TypeScript (the caller's own),
 * counted by reason: a config the core refuses is refused, or answered, as TypeScript's prepare does. Nothing of Node's.
 */
import type { Config } from "../../config";
import { encodeCorpus } from "./run-corpus";
import { coreModeBackend, type RunBackend } from "./run-backend";
import { feedTheLoops } from "./core-result";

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
    /** Left to TypeScript, by reason */
    fallback: Record<string, number>;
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
    const config_made = encodeCorpus(config);
    const options_made = encodeCorpus(every_lane_dead_end ? { every_lane_dead_end: true } : {});
    return {
        text: JSON.stringify({ kind: "prepare_only", config: config_made.text, options: options_made.text }),
        live: [...config_made.live, ...options_made.live],
    };
}

/**
 * The crafts of `config`'s prepare step from the core, where a backend is installed in core mode; undefined where none is,
 * or where the prepare is left to TypeScript (counted by reason). `every_lane_dead_end`: the config is already the one with
 * every lane a dead end (`craftsWithBackpressure`), and the core is told so.
 */
export function corePrepare(config: Config, every_lane_dead_end: boolean): CorePrepared | undefined {
    const to = coreModeBackend();
    if (to === undefined) return undefined;
    let counts = counted.get(to);
    if (counts === undefined) counted.set(to, counts = { asked: 0, answered: 0, fallback: {}, core_ms: 0 });
    const typescript = (reason: string): undefined => {
        counts.fallback[reason] = (counts.fallback[reason] ?? 0) + 1;
        to.log({ kind: "prepare_only", core: false, reason, every_lane_dead_end });
        return undefined;
    };
    const request = prepareOnlyRequestOf(config, every_lane_dead_end);
    if (request.live.length > 0) return typescript("live member");
    counts.asked++;
    const started = now();
    let answer: any;
    try {
        answer = JSON.parse(to.core.run(request.text));
    } catch (error) {
        answer = { ok: false, refused: `call: ${error instanceof Error ? error.message : String(error)}` };
    }
    const core_ms = now() - started;
    counts.core_ms += core_ms;
    if (answer?.ok !== true || answer.kind !== "prepare_only") return typescript(`core refused: ${String(answer?.refused ?? "no answer")}`);
    const crafts = answer.crafts as [string, number][];
    const ticks = Number(answer.ticks);
    // the prepare's ticks, as TypeScript's prepare step counts them in an open ledger
    feedTheLoops({ prepare: ticks });
    counts.answered++;
    to.log({ kind: "prepare_only", core: true, ticks, core_ms, every_lane_dead_end });
    return { crafts, ticks };
}
