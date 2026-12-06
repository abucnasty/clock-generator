/**
 * The run backend: a second simulator behind the run seam, in place of `simulateBuild` (unclocked-run.ts, below the run memo),
 * installed by a Node caller (scripts/blast/blast.core.ts loads the Rust core's add-on) or by the site's generation workers
 * (the core as WebAssembly, where the site's switch is on). Off unless one is installed: with
 * none, `backendRun` calls the TypeScript run as it is, and nothing is read, encoded or counted.
 *
 * This module holds nothing of Node's, so a browser bundle that reaches it imports no add-on.
 *
 * - Shadow mode: TypeScript makes the run and its result is what the caller gets. The request is encoded before the run (the
 *   codec's texts, `requestOf`: the config, and the options as entered without `logger`, `debug` and
 *   `debug_steps`); the core is asked after TypeScript's result is complete; then what both gave is compared: the twelve corpus
 *   fields as codec values (`sameAsTheCore`), the ticks and loops of each tick loop, and the fill reports. For a run the core can answer
 *   (`fallbackReasonOf`), the core is asked for the widened members too, the whole result is built from its answer
 *   (core-result.ts `builtRunOf`) and compared with TypeScript's own, member by member (the second shadow). A difference, a
 *   refusal and an error are told to the installer's log and counted. The core's answer never reaches a caller, and nothing
 *   is written to the tick ledger, the maker log or a logger of the run.
 * - Core mode: for a run the core can answer, TypeScript does not simulate: the result is built from the core's answer, its
 *   loops, warm-up shadow and fill reports go through the ledger's and the fill's own bookkeeping, and it is returned. Any
 *   other run, a refusal of the core (`ok: false`: what its config and options refuse, given before any tick, or an error of
 *   the run: TypeScript then throws its own error, of its own class) and an answer the builder cannot use (a member refused)
 *   go to TypeScript, counted by reason. Each run's line carries its ms (core call, building, TypeScript's fallback).
 * - A second hook, above the seam: the loss trials on the copies (`copiesLossRun`), whose run the seam leaves to TypeScript
 *   (its `on_context` installs the lanes); the hook asks the core with the seam's texts it rebuilds and the layout.
 */
import { configForSimulator } from "./core-config";
import type { Config } from "../../config";
import type { BuildRun, RunOptions } from "./unclocked-run";
import type { LossOutcome } from "../disturbance-trial";
import { CORPUS_FIELDS, decodeCorpus, encodeCorpus, sameCodecValue, type CorpusField } from "./run-corpus";
import { tickLedgerOn, tickPurposeRunning, tickScopeNow, withLoopsWatched, type LoopCount } from "../tick-ledger";
import { tapFills } from "../runner/steps/backpressure-fill-step";
import { aloneReadOf, answerRefusalOf, builtRunOf, configFallbackOf, copiesTakesOf, exactFallbackOf, fallbackReasonOf, feedTheFills, feedTheLoops, feedTheShadow, lossOutcomeOf, madeAtEndsOf,
    membersAsked, mirroredBudgetErrorOf, mirroredErrorOf, onLiveRead, outputBeltOf, runDifferences, stockFormNow, stockOf, unprovenFallbackOf, valueDifferences, type Difference, type RunDerivations } from "./core-result";
import { FractionalSwingsRefusedError } from "../sequence/cycle/swing-distribution";
import { ClockWindowCycleLimitError } from "./clock-window-cycle-limit";
import { makerLogOn } from "../maker-log";
import type { OutputBeltRun } from "../output-belt-run";

/** The core, as its installer binds it: a request text in, a result text out (never a throw for a refusal) */
export interface CoreCall {
    run(request: string): string;
    /**
     * Where the installer turns the batch call on (CORE_ADAPTER_BATCH): several requests in one call, made on the add-on's
     * threads; each answer text byte for byte the one `run` gives for it, in request order, and each run's ms
     */
    batch?(requests: string[]): { answers: string[]; memberMs: number[] };
}

/** What the backend tells its installer: one event a difference, a refusal or an error (and in core mode one a run) */
export type BackendEvent = Record<string, unknown>;

export interface RunBackend {
    mode: "shadow" | "core";
    core: CoreCall;
    log(event: BackendEvent): void;
    /** Makes the request sent to the core from the encoded one (the negative control moves a window); the identity where unset */
    alter?: (request: string) => string;
    /** Changes the core's parsed answer before it is used (the negative control of the second shadow and core mode) */
    alterAnswer?: (answer: any) => void;
    /**
     * CORE_ADAPTER_UNREAD: a run made inside `withMembersUnread` (its callers read neither its final history nor its state
     * transitions) asks the core for neither; unset, every run asks for both
     */
    unread?: boolean;
    /**
     * Shadow mode, CORE_ADAPTER_STOCK_CHECK: each answered stock run is asked once more in the other compact form (run lists
     * against the periodic form), and both, read by `stockOf`, are compared deep and exact (`counts.stock_forms`)
     */
    checkStockForms?: boolean;
    /**
     * CORE_ADAPTER_AHEAD (default on): core mode leaves a run whose config the core refuses at its belts (`configFallbackOf`) to
     * TypeScript before its request is built, and the batch call does not ask it; shadow mode checks the rule against the core's
     * answers (`counts.ahead`)
     */
    refuseAhead?: boolean;
    /**
     * CORE_ADAPTER_ALONE: the hook above the seam for the lane check's run of one copy alone (`aloneLaneRun`, shared-lane-verdict.ts
     * `runAlone`), answered from the core's `drops` member; unset, those runs pass the seam as readers
     */
    alone?: boolean;
    /**
     * CORE_ADAPTER_LADDER: the hook above the seam for the rate judge's ladder run of the copies (`ladderLaneRun`,
     * shared-lane-verdict.ts `ladderRunOf`), asked of the core by `go_on_at` with `stop_at`; unset, those runs pass
     * the seam as readers
     */
    ladder?: boolean;
    /**
     * CORE_ADAPTER_SPAN: the hook above the seam for the lane verdict's span run of the copies (`copiesSpanRun`,
     * shared-lane-verdict.ts `copiesSpanOf` under `copiesRunOf`), answered from the core's `copies` member: `made`, `run_last_tick`
     * and the output belt's hands; unset, those runs pass the seam as readers
     */
    span?: boolean;
    /**
     * CORE_ADAPTER_TAKES: the hook above the seam for the lane verdict's run of the copies read whole (`copiesTakesRun`,
     * shared-lane-verdict.ts `copyLaneTakes`), answered from the core's `copies` member; unset, those runs pass the seam as readers
     */
    takes?: boolean;
    /**
     * Core mode, CORE_ADAPTER_MIRRORED_CHECK: where the core's refusal gives TypeScript's error (core-result.ts `mirroredErrorOf`),
     * TypeScript's run is made as well and the error it throws compared with the one thrown (class, message, the output swings a
     * cycle, reason), counted and logged; the one thrown is the core's either way
     */
    checkMirrored?: boolean;
}

/** The second shadow's counts: the whole result built from the core's answer against TypeScript's */
export interface FullCounts {
    compared: number;
    equal: number;
    differ: number;
    /** Differences by member (a run can differ in several) */
    differ_members: Record<string, number>;
    /** Runs not built, by reason (the run kind is TypeScript's, or the answer cannot make the result) */
    not_built: Record<string, number>;
}

/** Core mode's counts */
export interface CoreModeCounts {
    /** Runs the core answered: TypeScript made none of them */
    answered: number;
    /** Runs TypeScript made, by reason */
    fallback: Record<string, number>;
    /** Of them, runs where the core panicked */
    panics: number;
    /** Reads of a member the core does not give (each throws), by member */
    live_reads: Record<string, number>;
    /** ms in the core's calls, in building results and feeding the bookkeeping, and in TypeScript's fallback runs */
    core_ms: number;
    build_ms: number;
    fallback_ms: number;
    /** Ticks of the runs the core answered */
    answered_ticks: number;
    /** Runs where TypeScript's error was thrown from the core's refusal, TypeScript making none of them (`mirroredErrorOf`) */
    mirrored: number;
    /** Of them, with `checkMirrored`: TypeScript's error made beside it, and how many differed */
    mirror_checked: number;
    mirror_differ: number;
}

export interface ShadowCounts {
    mode: "shadow" | "core";
    /** Runs that passed the backend */
    runs: number;
    /** Runs the core was asked to make */
    calls: number;
    /** Runs whose core answer was compared */
    compared: number;
    equal: number;
    differ: number;
    /** Differences by member (a run can differ in several) */
    differ_members: Record<string, number>;
    /** Core refusals by reason (a refusal named by the core, a panic it caught, an error of the call) */
    refused: Record<string, number>;
    /** Runs not sent: TypeScript threw (`threw`), or the request holds a live member */
    not_sent: Record<string, number>;
    /** Text sent and received, in UTF-16 code units (the texts are ASCII: bytes) */
    bytes_in: number;
    bytes_out: number;
    ts_ms: number;
    core_ms: number;
    /** By the ledger's purpose (null: no ledger open): runs, equal (shadow) or answered (core mode) */
    by_purpose: Record<string, { runs: number; equal: number }>;
    full: FullCounts;
    core_mode: CoreModeCounts;
    /** The hook above the seam for the loss trials on the copies (`copiesLossRun`) */
    copies_hook: CopiesHookCounts;
    /** The hook above the seam for the lane check's run of one copy alone (`aloneLaneRun`), in the same counts */
    alone_hook: CopiesHookCounts;
    /** The hook above the seam for the rate judge's ladder run of the copies (`ladderLaneRun`) */
    ladder_hook: LadderHookCounts;
    /** The hook above the seam for the lane verdict's span run of the copies (`copiesSpanRun`), in the same counts */
    span_hook: CopiesHookCounts;
    /** The hook above the seam for the lane verdict's run of the copies read whole (`copiesTakesRun`), in the same counts */
    takes_hook: CopiesHookCounts;
    /**
     * Shadow mode: the config rule (`configFallbackOf`) against the core's answer, run by run: `checked`; `wrong` where the rule
     * names a refusal and the core answered; `missed` where the core refused at a belt (strategy or lane) and the rule named none
     */
    ahead: { checked: number; wrong: number; missed: number };
    /** The batch call (`beginPrefetchedRuns`), where the installer turned it on */
    batch: BatchCounts;
    /** The form the stock was asked in (core-result.ts `stockFormNow`, at the install) */
    stock_form: string;
    /**
     * Runs asked without their final history and transitions (`withMembersUnread`, where `unread` is on): `runs`; of them asked
     * again whole because the run memo could keep the run (`reasked`)
     */
    unread: { runs: number; reasked: number };
    /** Shadow mode with `checkStockForms`: stock runs whose two compact forms were compared, equal, differing, and the bytes of each */
    stock_forms: { compared: number; equal: number; differ: number; not_compared: number; runs_bytes: number; periods_bytes: number };
    /** Requests of a run on the copies made (`copiesRequestOf`, every hook), and of them those whose layout carries the run's own config */
    copies_requests: { made: number; with_config: number };
}

/**
 * The batch call's counts: answers made ahead of a group's loop, then handed to its runs as they ask (`ask`), or never handed
 * (a member past the loop's stop, a memo hit) and dropped when the group ends
 */
export interface BatchCounts {
    /** Groups prefetched, and the runs the group's own inputs named (before the dedup) */
    groups: number;
    named: number;
    /** Requests sent in batches (distinct texts), and of them answers handed to a run and answers dropped unused */
    sent: number;
    used: number;
    unused: number;
    /** Runs asked inside a group whose text no prefetched answer had (asked alone, as without the batch) */
    missed: number;
    /** Inputs that could not be built (the group then runs as without the batch) */
    input_errors: number;
    /** ms of the batch calls (wall), the sum of their runs' own ms, of the used ones, and of the dropped ones (wasted) */
    ms: number;
    member_ms: number;
    used_ms: number;
    wasted_ms: number;
    /** ms building the groups' requests */
    request_ms: number;
}

/**
 * The counts of the hook above the run seam (`copiesLossRun`): the loss trials on the copies, whose run the seam cannot hand
 * to the core (its `on_context` installs the lanes the caller's model reads). Its runs pass the seam only where TypeScript makes them.
 */
export interface CopiesHookCounts {
    /** Runs that reached the hook */
    runs: number;
    /** Shadow mode: the hook's request texts against the ones the seam was given for the same run (exact) */
    request_equal: number;
    request_differ: number;
    /** Shadow mode: the seam saw no run of the copies, or more than one, inside the hook's run */
    request_not_seen: number;
    /** Shadow mode: what the hook would return against what TypeScript returned to the caller (deep, exact), and the loops and fills */
    compared: number;
    equal: number;
    differ: number;
    differ_members: Record<string, number>;
    /** Core refusals by reason (both modes) */
    refused: Record<string, number>;
    /** Shadow mode: TypeScript threw */
    threw: number;
    /** Core mode: runs the core answered (TypeScript made none of them, and the seam saw none) */
    answered: number;
    /** Core mode: runs TypeScript made, by reason (each passes the seam, which counts it too: a reader) */
    fallback: Record<string, number>;
    panics: number;
    /** ms in the core's calls, in building and feeding the bookkeeping, in TypeScript's runs (shadow mode: every run; core mode: the fallbacks) */
    core_ms: number;
    build_ms: number;
    ts_ms: number;
    answered_ticks: number;
}

/**
 * The seam input of the lane check's run of one copy alone, as the hook rebuilds it (`clockSeamInputs`): the as-built config, the
 * options as entered (start rule applied), the ids its recorders keep (takers and output inserters) and the takers (`handOf`)
 */
export interface AloneSeamInput {
    config: Config;
    options: RunOptions;
    ids: readonly string[];
    taker_ids: readonly string[];
}

/** What callers read of a run of one copy alone (shared-lane-verdict.ts `AloneRun`): each recorder's public members, the last tick, the hands */
export interface AloneRead {
    recorders: Map<string, { readonly hands: readonly unknown[]; readonly pickups: readonly unknown[]; readonly hand_ends: readonly number[]; last_tick: number }>;
    last_tick: number;
    handOf: (inserter_id: string, item: string) => number;
}

/**
 * The seam input of a run on the copies, as the hook rebuilds it: the as-built config, the options as entered (start rule
 * applied), the layout, and the config `runOnSharedLanes` was given (shared-lane-model.ts), which its `installSharedLanes`
 * reads for the shared lanes and the output belt
 */
export interface CopiesSeamInput {
    config: Config;
    options: RunOptions;
    layout: unknown;
    record_config: Config;
}

/** What the seam saw of the hook's run in shadow mode: its request texts, loops and fills */
interface SeamSeen {
    config_text: string;
    options_text: string;
    loops: Record<string, LoopCount>;
    fills: string[];
}

let backend: RunBackend | undefined;
let openDefault: (() => void) | undefined;

/** A platform entry point can defer loading the simulator until the first request. */
export function registerRunBackend(open: () => void): void {
    openDefault = open;
}

function activeBackend(): RunBackend | undefined {
    if (backend === undefined) openDefault?.();
    return backend;
}

let counts: ShadowCounts | undefined;
/** Set while the hook's TypeScript run is made in shadow mode: the seam hands it what it saw of the copies run */
let seam_seen: SeamSeen[] | undefined;
/** Which hook set `seam_seen`: the seam hands it the runs of that hook's kind only */
let seam_watch: "copies" | "alone" | "ladder" | "span" | "takes" | undefined;

const now = (): number => (typeof performance === "undefined" ? Date.now() : performance.now());

const emptyCounts = (mode: "shadow" | "core"): ShadowCounts => ({ mode, runs: 0, calls: 0, compared: 0, equal: 0, differ: 0, differ_members: {}, refused: {},
    not_sent: {}, bytes_in: 0, bytes_out: 0, ts_ms: 0, core_ms: 0, by_purpose: {},
    full: { compared: 0, equal: 0, differ: 0, differ_members: {}, not_built: {} },
    core_mode: { answered: 0, fallback: {}, panics: 0, live_reads: {}, core_ms: 0, build_ms: 0, fallback_ms: 0, answered_ticks: 0, mirrored: 0, mirror_checked: 0, mirror_differ: 0 },
    copies_hook: { runs: 0, request_equal: 0, request_differ: 0, request_not_seen: 0, compared: 0, equal: 0, differ: 0, differ_members: {}, refused: {},
        threw: 0, answered: 0, fallback: {}, panics: 0, core_ms: 0, build_ms: 0, ts_ms: 0, answered_ticks: 0 },
    alone_hook: { runs: 0, request_equal: 0, request_differ: 0, request_not_seen: 0, compared: 0, equal: 0, differ: 0, differ_members: {}, refused: {},
        threw: 0, answered: 0, fallback: {}, panics: 0, core_ms: 0, build_ms: 0, ts_ms: 0, answered_ticks: 0 },
    ladder_hook: { runs: 0, request_equal: 0, request_differ: 0, request_not_seen: 0, compared: 0, equal: 0, differ: 0, differ_members: {}, refused: {},
        threw: 0, answered: 0, fallback: {}, panics: 0, core_ms: 0, build_ms: 0, ts_ms: 0, answered_ticks: 0, stopped_at: {}, calls: 0, judge_calls: 0 },
    span_hook: { runs: 0, request_equal: 0, request_differ: 0, request_not_seen: 0, compared: 0, equal: 0, differ: 0, differ_members: {}, refused: {},
        threw: 0, answered: 0, fallback: {}, panics: 0, core_ms: 0, build_ms: 0, ts_ms: 0, answered_ticks: 0 },
    takes_hook: { runs: 0, request_equal: 0, request_differ: 0, request_not_seen: 0, compared: 0, equal: 0, differ: 0, differ_members: {}, refused: {},
        threw: 0, answered: 0, fallback: {}, panics: 0, core_ms: 0, build_ms: 0, ts_ms: 0, answered_ticks: 0 },
    ahead: { checked: 0, wrong: 0, missed: 0 },
    batch: { groups: 0, named: 0, sent: 0, used: 0, unused: 0, missed: 0, input_errors: 0, ms: 0, member_ms: 0, used_ms: 0, wasted_ms: 0, request_ms: 0 },
    stock_form: stockFormNow(), unread: { runs: 0, reasked: 0 },
    stock_forms: { compared: 0, equal: 0, differ: 0, not_compared: 0, runs_bytes: 0, periods_bytes: 0 },
    copies_requests: { made: 0, with_config: 0 } });

/** Set while a run is made whose callers read neither its final history nor its transitions (`withMembersUnread`) */
let unread_scope = false;

/**
 * `work`, whose first seam run's callers read neither its final history nor its state transitions: in core mode and shadow mode,
 * where the installer turned `unread` on and neither the maker log nor the tick ledger is open, the core is asked for neither
 * (core-result.ts `membersAsked`), and the result's two members are traps (a read is counted and throws). Elsewhere `work`
 * as it is. The callers are in trial.ts.
 */
export function withMembersUnread<T>(work: () => T): T {
    if (activeBackend() === undefined) return work();
    const was = unread_scope;
    unread_scope = true;
    try {
        return work();
    } finally {
        unread_scope = was;
    }
}

/** Whether a run made now asks for no final history and no transitions */
function unreadNow(to: RunBackend, inside: boolean): boolean {
    return inside && to.unread === true && !makerLogOn() && !tickLedgerOn();
}

/** The answers of the open group (`beginPrefetchedRuns`), by the exact request text sent: each handed over once at most */
let prefetched: Map<string, { text: string; ms: number }> | undefined;

/** The batch call's ms for the answer the last `ask` took from the open group; undefined where it called the core itself */
let last_batched: number | undefined;

const bump = (into: Record<string, number>, key: string) => { into[key] = (into[key] ?? 0) + 1; };

/** Installs the backend every seam run is made through (undefined turns it off); the counts start again */
export function installRunBackend(next: RunBackend | undefined): void {
    backend = next;
    counts = next === undefined ? undefined : emptyCounts(next.mode);
    seam_seen = undefined;
    seam_watch = undefined;
    prefetched = undefined;
    const counted = counts;
    onLiveRead(counted === undefined ? undefined : member => bump(counted.core_mode.live_reads, member));
}

/** Whether a backend is installed */
export function runBackendOn(): boolean {
    return activeBackend() !== undefined;
}

/** The backend where one is installed in core mode, for a request outside the seam (core-check.ts: the prepare alone); else undefined */
export function coreModeBackend(): RunBackend | undefined {
    const current = activeBackend();
    return current?.mode === "core" ? current : undefined;
}

/** The counts since the backend was installed (undefined where none is) */
export function runBackendCounts(): ShadowCounts | undefined {
    return counts === undefined ? undefined : JSON.parse(JSON.stringify(counts)) as ShadowCounts;
}

/**
 * The request of a run as the core takes it: `{"config": <config codec text>, "options": <options codec text>}`, the texts
 * exactly as the corpus dumps hold them (scripts/blast/corpus-dump.ts), with the members asked for where given, and the paths
 * of any live member in them
 */
export function requestOf(config: Config, options: RunOptions, members?: Record<string, boolean>): { text: string; config_text: string; options_text: string; live: string[] } {
    const { logger: _logger, debug: _debug, debug_steps: _debug_steps, ...entered } = options;
    const config_made = encodeCorpus(configForSimulator(config));
    const options_made = encodeCorpus(entered);
    return {
        text: JSON.stringify({ config: config_made.text, options: options_made.text, ...(members !== undefined && { members }) }),
        config_text: config_made.text,
        options_text: options_made.text,
        live: [...config_made.live.map(at => `config${at.slice(1)}`), ...options_made.live.map(at => `options${at.slice(1)}`)],
    };
}

/** A value of the core's result in the codec as TypeScript writes it (to show it): decoded (its markers revived), then encoded again */
export const asCodec = (value: unknown): string => encodeCorpus(decodeCorpus(JSON.stringify(value))).text;

/**
 * Whether TypeScript's codec text and a value of the core's answer are the same value (`sameCodecValue`, both decoded); a
 * text or value that cannot be decoded (a live member, none) is the same as nothing
 */
export function sameAsTheCore(ts_text: string, core_value: unknown): boolean {
    try {
        return sameCodecValue(decodeCorpus(ts_text), decodeCorpus(JSON.stringify(core_value)));
    } catch {
        return false;
    }
}

/** Whether TypeScript's fill reports (codec texts) and the core's (`fills` of its answer) differ */
function fillsDiffer(ts_fills: string[], core_fills: unknown): boolean {
    const fills = Array.isArray(core_fills) ? core_fills : [];
    return fills.length !== ts_fills.length || fills.some((fill, index) => !sameAsTheCore(ts_fills[index], fill));
}

/** The core's loops by the ledger's tick loops: the fill and the plan's second prepare are prepare loops, an extra span a simulate loop */
export function coreLoopsByTickLoop(loops: Record<string, number | null>): Record<string, LoopCount> {
    const add = (into: Record<string, LoopCount>, loop: string, ticks: number | null | undefined) => {
        if (ticks === null || ticks === undefined) return;
        const at = into[loop] ??= { ticks: 0, loops: 0 };
        at.ticks += ticks;
        at.loops++;
    };
    const out: Record<string, LoopCount> = {};
    add(out, "prepare_step", loops.prepare);
    add(out, "prepare_step", loops.backpressure_prepare);
    add(out, "prepare_step", loops.fill);
    add(out, "warmup_step", loops.warm_up);
    add(out, "simulate_step", loops.span);
    add(out, "simulate_step", loops.extra_span);
    add(out, "loss_trials", loops.loss);
    return out;
}

/** The members in which TypeScript's run and the core's answer differ, each with both values */
export function differencesOf(ts: { fields: Record<string, string>; loops: Record<string, LoopCount>; fills: string[] }, core: any): { member: string; ts: unknown; core: unknown }[] {
    const out: { member: string; ts: unknown; core: unknown }[] = [];
    for (const field of CORPUS_FIELDS) {
        const absent = core.fields?.[field] === undefined;
        if (absent || !sameAsTheCore(ts.fields[field], core.fields[field])) {
            out.push({ member: `field ${field}`, ts: ts.fields[field], core: absent ? "<absent>" : asCodec(core.fields[field]) });
        }
    }
    const core_loops = coreLoopsByTickLoop(core.loops ?? {});
    for (const loop of new Set([...Object.keys(ts.loops), ...Object.keys(core_loops)])) {
        const a = ts.loops[loop], b = core_loops[loop];
        if (a?.ticks !== b?.ticks || a?.loops !== b?.loops) out.push({ member: `loop ${loop}`, ts: a ?? null, core: b ?? null });
    }
    if (fillsDiffer(ts.fills, core.fills)) {
        out.push({ member: "fill reports", ts: ts.fills, core: Array.isArray(core.fills) ? core.fills.map(asCodec) : [] });
    }
    return out;
}

/** Asks the core: its parsed answer (a refusal where the call threw or gave no JSON), counted; its ms to `own` where given (the
 * hook's), else in core mode to core mode's */
function ask(to: RunBackend, counted: ShadowCounts, request: string, own?: { core_ms: number }): any {
    const sent = to.alter === undefined ? request : to.alter(request);
    counted.calls++;
    counted.bytes_in += sent.length;
    const started = now();
    let answer: any;
    last_batched = undefined;
    // the open group's answer to this exact text, made by the batch call (the answer `run` gives), handed over once
    const ahead = prefetched?.get(sent);
    if (prefetched !== undefined) {
        if (ahead === undefined) {
            counted.batch.missed++;
        } else {
            prefetched.delete(sent);
            counted.batch.used++;
            counted.batch.used_ms += ahead.ms;
            last_batched = ahead.ms;
        }
    }
    try {
        const text = ahead !== undefined ? ahead.text : to.core.run(sent);
        counted.bytes_out += text.length;
        answer = JSON.parse(text);
    } catch (error) {
        answer = { ok: false, refused: `call: ${error instanceof Error ? error.message : String(error)}` };
    } finally {
        const ms = now() - started;
        counted.core_ms += ms;
        if (own !== undefined) own.core_ms += ms;
        else if (to.mode === "core") counted.core_mode.core_ms += ms;
    }
    if (answer?.ok === true) to.alterAnswer?.(answer);
    return answer;
}

/**
 * Opens a group: the answers of the runs `inputs` names are made ahead by one batch call (the add-on's threads), for a loop
 * of independent runs issued one after another, run between this call and `end()` (in a `finally`). Where no backend with
 * the batch call is installed, or a group is open already: undefined, and `inputs` is not called. Nothing else changes:
 * every run of the loop passes the seam and the backend as before (its sequence number, purpose, memo, feeds, log line,
 * counts); only the text the core returns for a request (`ask`) is taken from the batch where the batch made one for that
 * exact text, which the add-on answers as a call of its own would. The answers the loop does not ask for (a
 * member past its stop, a run the memo hands out) are dropped at `end()`, counted as wasted (`counts.batch`); a run `inputs`
 * did not name, or named differently, is asked alone (`missed`).
 */
export function beginPrefetchedRuns(inputs: () => readonly (readonly [Config, RunOptions, boolean?])[]): { end(): void } | undefined {
    const to = activeBackend();
    const counted = counts;
    if (to === undefined || counted === undefined || to.core.batch === undefined || prefetched !== undefined) return undefined;
    const batch = counted.batch;
    const started = now();
    const texts: string[] = [];
    try {
        const seen = new Set<string>();
        const named = inputs();
        batch.named += named.length;
        for (const [config, options, unread] of named) {
            // as the backend would ask: runs it leaves to TypeScript before the request, and requests with a live member, are not asked;
            // a run its loop makes inside `withMembersUnread` (the third element) with the members it then asks for
            if (fallbackReasonOf(options, config) !== undefined) continue;
            if (to.refuseAhead === true && configFallbackOf(config, { options }) !== undefined) continue;
            const request = requestOf(config, options, membersAsked(options, unreadNow(to, unread === true)));
            if (request.live.length > 0) continue;
            const sent = to.alter === undefined ? request.text : to.alter(request.text);
            if (seen.has(sent)) continue;
            seen.add(sent);
            texts.push(sent);
        }
    } catch {
        batch.input_errors++;
        batch.request_ms += now() - started;
        return undefined;
    }
    batch.request_ms += now() - started;
    const table = new Map<string, { text: string; ms: number }>();
    if (texts.length > 0) {
        const asked = now();
        let made: { answers: string[]; memberMs: number[] } | undefined;
        try {
            made = to.core.batch(texts);
        } catch {
            made = undefined;
        }
        const ms = now() - asked;
        batch.ms += ms;
        counted.core_ms += ms;
        if (to.mode === "core") counted.core_mode.core_ms += ms;
        if (made === undefined || made.answers.length !== texts.length) {
            batch.input_errors++;
        } else {
            batch.groups++;
            batch.sent += texts.length;
            texts.forEach((text, i) => {
                const member_ms = Number(made!.memberMs[i] ?? 0);
                batch.member_ms += member_ms;
                table.set(text, { text: made!.answers[i], ms: member_ms });
            });
        }
    }
    prefetched = table;
    let ended = false;
    return { end() {
        if (ended) return;
        ended = true;
        if (prefetched === table) prefetched = undefined;
        // made, never handed over: counted here only
        for (const left of table.values()) {
            batch.unused++;
            batch.wasted_ms += left.ms;
        }
        table.clear();
    } };
}

/**
 * Makes a run through the backend: `simulate` (TypeScript's `simulateBuild`) where none is installed; in shadow mode, `simulate`
 * and then the core, compared; in core mode, the core where it can answer, else `simulate`. `fieldsOf` gives the twelve corpus
 * fields of TypeScript's run (corpusFieldValues); `derive` what the builder takes from unclocked-run.ts.
 */
export function backendRun(config: Config, options: RunOptions, simulate: () => BuildRun,
    fieldsOf: (made: BuildRun) => Record<CorpusField, unknown>, derive: RunDerivations, keeps?: (ticks: number) => boolean): BuildRun {
    const to = activeBackend();
    const counted = counts;
    if (to === undefined || counted === undefined) return simulate();
    const seq = counted.runs++;
    // the ledger's purpose where one is open; else the one it would count (no ledger without the maker log)
    const purpose = tickScopeNow()?.purpose ?? tickPurposeRunning();
    const by_purpose = counted.by_purpose[String(purpose)] ??= { runs: 0, equal: 0 };
    by_purpose.runs++;
    // a planning run (no cold start) is asked whole: its callers read its final history
    const unread = unreadNow(to, unread_scope) && options.cold_start === true;
    // the scope is the first seam run inside it: any run after it, or nested in it (a fallback's), asks every member
    unread_scope = false;
    return to.mode === "core"
        ? coreModeRun(to, counted, seq, purpose, by_purpose, config, options, simulate, derive, unread, keeps)
        : shadowRun(to, counted, seq, purpose, by_purpose, config, options, simulate, fieldsOf, derive, unread);
}

/** The ticks a run made, from the core's answer (the field the run memo keeps by) */
const ticksOf = (answer: any): number => Number(answer?.fields?.ticks_simulated);

/** The other compact form's members of a stock run, for the shadow's check of the two forms */
function otherFormMembers(options: RunOptions, unread: boolean): Record<string, boolean> {
    const asked = membersAsked(options, unread);
    const { stock_runs: _runs, stock_periods: _periods, ...rest } = asked;
    return { ...rest, ...(asked.stock_periods === true ? { stock_runs: true } : { stock_periods: true }) };
}

function shadowRun(to: RunBackend, counted: ShadowCounts, seq: number, purpose: string | null, by_purpose: { runs: number; equal: number },
    config: Config, options: RunOptions, simulate: () => BuildRun, fieldsOf: (made: BuildRun) => Record<CorpusField, unknown>, derive: RunDerivations,
    unread = false): BuildRun {
    // the run kinds the core answers in core mode are asked for the widened members, and their whole result is compared
    const fallback = fallbackReasonOf(options, config);
    if (fallback === undefined && unread) counted.unread.runs++;
    // the request before the run: the run may write into what it was given
    const request = requestOf(config, options, fallback === undefined ? membersAsked(options, unread) : undefined);
    // the stock in the other compact form, for the check of the two (asked after the run, made before it)
    const other_form = fallback === undefined && to.checkStockForms === true && options.machine_stock === true && to.alter === undefined && to.alterAnswer === undefined
        ? requestOf(config, options, otherFormMembers(options, unread)).text : undefined;
    const fills: string[] = [];
    const tapped_before = tapFills(report => { fills.push(encodeCorpus(report).text); });
    let made: BuildRun;
    let loops: Record<string, LoopCount>;
    const ts_started = now();
    try {
        ({ result: made, loops } = withLoopsWatched(simulate));
    } catch (error) {
        counted.not_sent.threw = (counted.not_sent.threw ?? 0) + 1;
        counted.ts_ms += now() - ts_started;
        tapFills(tapped_before);
        // a run TypeScript ends with an error, which the core would answer, is a difference of the second shadow
        if (fallback === undefined && request.live.length === 0) {
            const answer = ask(to, counted, request.text);
            if (answer?.ok === true) {
                counted.full.differ++;
                bump(counted.full.differ_members, "TypeScript threw, the core answered");
                to.log({ kind: "full_differ", seq, purpose, differences: [{ member: "(threw)", at: "", ts: String(error instanceof Error ? `${error.name}: ${error.message}` : error), core: "answered" }] });
            }
        }
        throw error;
    }
    const ts_ms = now() - ts_started;
    counted.ts_ms += ts_ms;
    tapFills(tapped_before);
    // a line a run: TypeScript's ms, and whether the core's whole result equalled TypeScript's (or why it was not built)
    const runLine = (full: string, ticks?: unknown) => to.log({ kind: "run", seq, purpose, ts_ms, full, ...shapeOf(options), ...(ticks !== undefined && { ticks }) });
    // a loss run of the copies that the hook above makes in shadow mode: the seam hands the hook what it was given and what the
    // run's loops and fills were, and asks the core nothing (the hook asks, with the layout the seam does not hold)
    if (seam_seen !== undefined && seam_watch === "copies" && options.build_copies !== undefined && options.disturbance_trial !== undefined) {
        seam_seen.push({ config_text: request.config_text, options_text: request.options_text, loops, fills });
        bump(counted.full.not_built, COPIES_AT_THE_HOOK);
        runLine(COPIES_AT_THE_HOOK);
        return made;
    }
    // a run of one copy alone that the hook above makes in shadow mode: likewise
    if (seam_seen !== undefined && seam_watch === "alone" && options.on_context !== undefined && options.build_copies === undefined) {
        seam_seen.push({ config_text: request.config_text, options_text: request.options_text, loops, fills });
        bump(counted.full.not_built, ALONE_AT_THE_HOOK);
        runLine(ALONE_AT_THE_HOOK);
        return made;
    }
    // a ladder run the hook above makes in shadow mode: likewise
    if (seam_seen !== undefined && seam_watch === "ladder" && options.go_on_at !== undefined && options.build_copies !== undefined) {
        seam_seen.push({ config_text: request.config_text, options_text: request.options_text, loops, fills });
        bump(counted.full.not_built, LADDER_AT_THE_HOOK);
        runLine(LADDER_AT_THE_HOOK);
        return made;
    }
    // a span or takes run of the copies the hooks above make in shadow mode: likewise
    if (seam_seen !== undefined && (seam_watch === "span" || seam_watch === "takes") && options.build_copies !== undefined && options.on_context !== undefined
        && options.go_on_at === undefined && options.disturbance_trial === undefined) {
        seam_seen.push({ config_text: request.config_text, options_text: request.options_text, loops, fills });
        const at_the_hook = seam_watch === "span" ? SPAN_AT_THE_HOOK : TAKES_AT_THE_HOOK;
        bump(counted.full.not_built, at_the_hook);
        runLine(at_the_hook);
        return made;
    }
    if (request.live.length > 0) {
        counted.not_sent["live member"] = (counted.not_sent["live member"] ?? 0) + 1;
        to.log({ kind: "not_sent", seq, purpose, reason: "live member", live: request.live });
        if (fallback === undefined) bump(counted.full.not_built, "live member");
        runLine(fallback ?? "live member");
        return made;
    }
    // TypeScript's result is complete: read it, then ask the core
    const values = fieldsOf(made);
    const fields: Record<string, string> = {};
    for (const field of CORPUS_FIELDS) fields[field] = encodeCorpus(values[field]).text;
    const answer = ask(to, counted, request.text);
    // the config rule core mode decides by before the request, against what the core said of the same config
    // (a run left to TypeScript by `fallbackReasonOf` is not checked: core mode asks nothing of it either way)
    if (to.refuseAhead === true && fallback === undefined) {
        const ahead = configFallbackOf(config, { options });
        counted.ahead.checked++;
        if (ahead !== undefined && answer?.ok === true) {
            counted.ahead.wrong++;
            to.log({ kind: "ahead_wrong", seq, purpose, ahead });
        } else if (ahead === undefined && answer?.ok !== true) {
            // every refusal the rule did not tell: a request built and then refused in core mode, by its reason
            counted.ahead.missed++;
            to.log({ kind: "ahead_missed", seq, purpose, refused: answer?.refused });
        }
    }
    if (answer?.ok !== true) {
        const reason = String(answer?.refused ?? "no answer");
        counted.refused[reason] = (counted.refused[reason] ?? 0) + 1;
        to.log({ kind: "refused", seq, purpose, reason, panic: answer?.panic === true });
        bump(counted.full.not_built, fallback ?? `core refused: ${reason}`);
        runLine(fallback ?? `core refused: ${reason}`);
        return made;
    }
    counted.compared++;
    const differences = differencesOf({ fields, loops, fills }, answer);
    if (differences.length === 0) {
        counted.equal++;
        by_purpose.equal++;
    } else {
        counted.differ++;
        for (const d of differences) counted.differ_members[d.member] = (counted.differ_members[d.member] ?? 0) + 1;
        to.log({ kind: "differ", seq, purpose, differences });
    }
    // the second shadow
    const not_built = fallback ?? answerRefusalOf(answer, options, unread);
    if (not_built !== undefined) {
        bump(counted.full.not_built, not_built);
        runLine(not_built, answer.ticks);
        return made;
    }
    if (other_form !== undefined) checkStockForms(to, counted, seq, purpose, answer, other_form);
    let full: Difference[];
    try {
        full = runDifferences(made, builtRunOf(config, options, answer, derive, unread), derive);
    } catch (error) {
        full = [{ member: "(build)", at: "threw", ts: "", core: String(error instanceof Error ? error.stack ?? error.message : error) }];
    }
    counted.full.compared++;
    if (full.length === 0) {
        counted.full.equal++;
    } else {
        counted.full.differ++;
        for (const member of new Set(full.map(d => d.member))) bump(counted.full.differ_members, member);
        to.log({ kind: "full_differ", seq, purpose, differences: full.slice(0, 24) });
    }
    runLine(full.length === 0 ? "equal" : "differ", answer.ticks);
    return made;
}

/**
 * The shadow's check of the two compact stock forms on a real answer: `answer` (in the form asked) and the same run asked
 * directly in the other form (`other_text`, not through `ask`: no call, byte or batch count moves), each read by `stockOf`,
 * compared deep and exact. A difference is logged (`stock_forms_differ`).
 */
function checkStockForms(to: RunBackend, counted: ShadowCounts, seq: number, purpose: string | null, answer: any, other_text: string): void {
    const forms = counted.stock_forms;
    let other: any;
    let other_length = 0;
    try {
        const text = to.core.run(other_text);
        other_length = text.length;
        other = JSON.parse(text);
    } catch {
        other = undefined;
    }
    if (other?.ok !== true || other.stock === undefined || answer.stock === undefined || other.stock?.refused !== undefined) {
        forms.not_compared++;
        return;
    }
    const periods = answer.stock.form === "periods" ? answer.stock : other.stock;
    const runs = answer.stock.form === "periods" ? other.stock : answer.stock;
    if (periods?.form !== "periods" || runs?.form !== "runs") {
        forms.not_compared++;
        return;
    }
    forms.runs_bytes += JSON.stringify(runs).length;
    forms.periods_bytes += JSON.stringify(periods).length;
    let differences: Difference[];
    try {
        differences = valueDifferences(stockOf(runs), stockOf(periods), "stock", 8);
    } catch (error) {
        differences = [{ member: "stock", at: "threw", ts: "", core: String(error instanceof Error ? error.message : error) }];
    }
    forms.compared++;
    if (differences.length === 0) {
        forms.equal++;
    } else {
        forms.differ++;
        to.log({ kind: "stock_forms_differ", seq, purpose, length: other_length, differences });
    }
}

function coreModeRun(to: RunBackend, counted: ShadowCounts, seq: number, purpose: string | null, by_purpose: { runs: number; equal: number },
    config: Config, options: RunOptions, simulate: () => BuildRun, derive: RunDerivations, unread = false, keeps?: (ticks: number) => boolean): BuildRun {
    const mode = counted.core_mode;
    // the ms of this run's core call (0 where the core was not asked), for its run line
    let core_ms = 0;
    // the ms the batch call spent on this run's answer, where it was made ahead (`beginPrefetchedRuns`)
    let batched: number | undefined = undefined;
    // the ms building this run's request text (0 where none was built)
    let request_ms = 0;
    const typescript = (reason: string, panic = false): BuildRun => {
        bump(mode.fallback, reason);
        if (panic) mode.panics++;
        const started = now();
        let threw = false;
        try {
            return simulate();
        } catch (error) {
            threw = true;
            throw error;
        } finally {
            const ms = now() - started;
            mode.fallback_ms += ms;
            counted.ts_ms += ms;
            to.log({ kind: "run", seq, purpose, core: false, reason, ts_ms: ms, core_ms, request_ms, ...(batched !== undefined && { batched }), ...(threw && { threw: true }), ...shapeOf(options) });
        }
    };
    const fallback = fallbackReasonOf(options, config);
    if (fallback !== undefined) return typescript(fallback);
    if (to.refuseAhead === true) {
        const ahead = configFallbackOf(config, { options });
        if (ahead !== undefined) return typescript(ahead);
    }
    const request_started = now();
    let request = requestOf(config, options, membersAsked(options, unread));
    request_ms = now() - request_started;
    if (request.live.length > 0) return typescript("live member");
    if (unread) counted.unread.runs++;
    const asked_at = mode.core_ms;
    let answer = ask(to, counted, request.text);
    // a run the run memo may keep (by its ticks) is handed to later callers that may read every member: asked again whole
    if (unread && answer?.ok === true && keeps !== undefined && keeps(ticksOf(answer))) {
        counted.unread.reasked++;
        unread = false;
        request = requestOf(config, options, membersAsked(options));
        answer = ask(to, counted, request.text);
    }
    core_ms = mode.core_ms - asked_at;
    batched = last_batched;
    if (answer?.ok !== true) {
        // a refusal that gives TypeScript's own error: thrown as TypeScript's run would throw it
        const mirrored = answer?.panic === true ? undefined : mirroredErrorOf(answer?.refused) ?? mirroredBudgetErrorOf(answer?.refused, config, options);
        if (mirrored !== undefined) mirroredThrow(to, mode, seq, purpose, mirrored, simulate, { core_ms, request_ms, ...shapeOf(options) });
        return typescript(`core refused: ${String(answer?.refused ?? "no answer")}`, answer?.panic === true);
    }
    const not_built = answerRefusalOf(answer, options, unread);
    if (not_built !== undefined) return typescript(not_built);
    const started = now();
    let built: BuildRun;
    try {
        built = builtRunOf(config, options, answer, derive, unread);
    } catch (error) {
        mode.build_ms += now() - started;
        return typescript(`adapter: ${error instanceof Error ? error.message : String(error)}`);
    }
    // what the run's own steps tell the generation's bookkeeping: its loops, its warm-up's shadow, its fill
    feedTheLoops(answer.loops ?? {});
    feedTheShadow(answer.shadow);
    feedTheFills(answer.fills);
    const build_ms = now() - started;
    mode.build_ms += build_ms;
    mode.answered++;
    mode.answered_ticks += Number(answer.ticks ?? 0);
    by_purpose.equal++;
    to.log({ kind: "run", seq, purpose, core: true, ticks: answer.ticks, core_ms, build_ms, request_ms, ...(batched !== undefined && { batched }), ...(unread && { unread: true }),
        ...shapeOf(options) });
    return built;
}

/**
 * Throws TypeScript's error made from the core's refusal (`mirroredErrorOf`), counted and logged as a run of the core. With
 * `checkMirrored`, TypeScript's run is made first and the error it throws is compared with this one: the class, the message,
 * the output swings a cycle (numerator and denominator) and the reason; the result is counted and goes on the run's line.
 */
function mirroredThrow(to: RunBackend, mode: CoreModeCounts, seq: number, purpose: string | null, mirrored: FractionalSwingsRefusedError | ClockWindowCycleLimitError,
    simulate: () => BuildRun, line: Record<string, unknown>): never {
    mode.mirrored++;
    let check: Record<string, unknown> | undefined;
    if (to.checkMirrored === true) {
        const started = now();
        let thrown: unknown = undefined;
        try {
            simulate();
        } catch (error) {
            thrown = error;
        }
        const ts_ms = now() - started;
        const sides = [thrown, mirrored].map(error => error instanceof FractionalSwingsRefusedError ? JSON.stringify({ message: error.message,
            swings_per_cycle: error.swings_per_cycle === undefined ? null : [error.swings_per_cycle.getNumerator, error.swings_per_cycle.getDenominator],
            reason: error.reason ?? null })
            : error instanceof ClockWindowCycleLimitError && mirrored instanceof ClockWindowCycleLimitError ? JSON.stringify({ name: error.name, message: error.message,
                rejection: error.rejection, arithmetic: error.arithmetic ?? null })
            : `not the class: ${error instanceof Error ? error.message : String(error)}`);
        const equal = sides[0] === sides[1];
        mode.mirror_checked++;
        if (!equal) mode.mirror_differ++;
        check = { equal, ts_ms, ...(!equal && { ts: sides[0], core: sides[1] }) };
    }
    to.log({ kind: "run", seq, purpose, core: true, mirrored: true, threw: true, reason: mirrored.message, ...line, ...(check !== undefined && { check }) });
    throw mirrored;
}

/** The seam's line for a copies loss run the hook above asks in shadow mode */
const COPIES_AT_THE_HOOK = "copies loss run (asked at the hook)";

/** The members the hook asks for: the warm-up's shadow, which an open ledger counts (`feedTheShadow`) */
const HOOK_MEMBERS = { shadow: true };

/**
 * The request of a run on the copies as the core takes it: the seam's config and options texts (`requestOf`, as the seam
 * gives them), the layout's codec text as `runOnSharedLanes` is given it (the copies record's `layout`) with
 * the config it was given as the layout's member `config` (the install of the shared lanes and the output belt reads that
 * config, shared-lane-model.ts `runOnSharedLanes`), and the members asked for; with the paths of any live member
 */
export function copiesRequestOf(input: CopiesSeamInput, members?: Record<string, boolean>): { text: string; config_text: string; options_text: string; layout_text: string; live: string[] } {
    const made = requestOf(input.config, input.options);
    const layout = encodeCorpus({ ...(input.layout as object), config: configForSimulator(input.record_config) });
    if (counts !== undefined) {
        counts.copies_requests.made++;
        if (input.record_config !== undefined && input.record_config !== null) counts.copies_requests.with_config++;
    }
    return {
        text: JSON.stringify({ config: made.config_text, options: made.options_text, copies: layout.text, ...(members !== undefined && { members }) }),
        config_text: made.config_text,
        options_text: made.options_text,
        layout_text: layout.text,
        live: [...made.live, ...layout.live.map(at => `copies${at.slice(1)}`)],
    };
}

/** Why the hook leaves a run to TypeScript before the core is asked, from its input alone; undefined where the core can answer it */
function copiesFallbackOf(input: CopiesSeamInput): string | undefined {
    // a later copy is whole or a part copy (a Set of the entities it holds, sent in the codec's `{"~set": [...]}`, which the
    // core reads); any other form is left to TypeScript by name
    const later = (input.layout as { copies?: { later?: unknown[] } })?.copies?.later;
    if (!Array.isArray(later) || later.some(copy => copy !== "whole" && !(copy instanceof Set))) return "a later copy neither whole nor a Set";
    return undefined;
}

/**
 * The hook above the run seam for the loss trials on the copies (shared-lane-model.ts `lossOutcomeOnSharedLanes`, called by
 * `triedOnCopies`' `runOf`, which reads nothing of the run but its `disturbance_trial`). `inputOf` gives the run's seam input as
 * `runOnSharedLanes` and `runClockOnBuild` make it; `simulate` is the TypeScript run (`runOnSharedLanes(...).disturbance_trial`).
 * - None installed: `simulate`, and nothing is read.
 * - Shadow mode: the request is made before the run; TypeScript makes the run (through the seam, which hands up its own request
 *   texts, loops and fills: compared exactly with the hook's request and the core's); then the core is asked and the loss outcome
 *   made from its answer is compared deep and exact with TypeScript's (`valueDifferences`). TypeScript's is returned.
 * - Core mode: the core's answer, with its loops, warm-up shadow and fills fed to the ledger's and the fill's own bookkeeping, as
 *   the seam's core mode feeds them; the run passes no seam. A refusal, an answer that makes no outcome and any run
 *   `copiesFallbackOf` names go to `simulate`, counted by reason.
 * Between the hook and the seam: `withoutOutsideSupply`, `runClockOnBuild` (`clockBuildInputs`, the start rule), and the run
 * memo, which takes no run with `on_context` or `build_copies` (`RunMemo.accepts`): no key, no hit.
 */
export function copiesLossRun(inputOf: () => CopiesSeamInput, simulate: () => LossOutcome): LossOutcome {
    const to = activeBackend();
    const counted = counts;
    if (to === undefined || counted === undefined) return simulate();
    const hook = counted.copies_hook;
    const seq = hook.runs++;
    const purpose = tickScopeNow()?.purpose ?? tickPurposeRunning();
    let input: CopiesSeamInput;
    let request: ReturnType<typeof copiesRequestOf>;
    let before: string | undefined;
    try {
        input = inputOf();
        before = copiesFallbackOf(input) ?? unprovenFallbackOf(input.config, { options: input.options, copies: true }) ?? exactFallbackOf(input.config, input.options, false)
            ?? (to.refuseAhead === true ? configFallbackOf(input.config, { options: input.options, copies: true }) : undefined);
        request = copiesRequestOf(input, HOOK_MEMBERS);
    } catch (error) {
        return hookTypeScript(to, hook, seq, purpose, `adapter: the request: ${error instanceof Error ? error.message : String(error)}`, simulate);
    }
    if (before === undefined && request.live.length > 0) before = "live member";
    return to.mode === "core"
        ? copiesCoreRun(to, counted, hook, seq, purpose, request, before, simulate)
        : copiesShadowRun(to, counted, hook, seq, purpose, request, before, simulate);
}

/** TypeScript's run at the hook, counted by reason (core mode's fallback; shadow mode's runs the hook does not ask) */
function hookTypeScript(to: RunBackend, hook: CopiesHookCounts, seq: number, purpose: string | null, reason: string, simulate: () => LossOutcome,
    panic = false, core_ms = 0): LossOutcome {
    bump(hook.fallback, reason);
    if (panic) hook.panics++;
    const started = now();
    let threw = false;
    try {
        return simulate();
    } catch (error) {
        threw = true;
        throw error;
    } finally {
        const ms = now() - started;
        hook.ts_ms += ms;
        to.log({ kind: "copies_run", seq, purpose, core: false, reason, ts_ms: ms, core_ms, ...(threw && { threw: true }) });
    }
}

function copiesShadowRun(to: RunBackend, counted: ShadowCounts, hook: CopiesHookCounts, seq: number, purpose: string | null,
    request: ReturnType<typeof copiesRequestOf>, before: string | undefined, simulate: () => LossOutcome): LossOutcome {
    if (before !== undefined) return hookTypeScript(to, hook, seq, purpose, before, simulate);
    const outer = seam_seen, outer_watch = seam_watch;
    const seen: SeamSeen[] = [];
    seam_seen = seen;
    seam_watch = "copies";
    let made: LossOutcome;
    const started = now();
    try {
        made = simulate();
    } catch (error) {
        seam_seen = outer;
        seam_watch = outer_watch;
        hook.threw++;
        hook.ts_ms += now() - started;
        // a run TypeScript ends with an error, which the core answers, is a difference
        const answer = ask(to, counted, request.text, hook);
        if (answer?.ok === true) {
            hook.differ++;
            bump(hook.differ_members, "TypeScript threw, the core answered");
            to.log({ kind: "copies_differ", seq, purpose, differences: [{ member: "(threw)", at: "", ts: String(error instanceof Error ? `${error.name}: ${error.message}` : error), core: "answered" }] });
        }
        throw error;
    }
    seam_seen = outer;
    seam_watch = outer_watch;
    const ts_ms = now() - started;
    hook.ts_ms += ts_ms;
    // the hook's request against what the seam was given for the same run
    const at_seam = seen.length === 1 ? seen[0] : undefined;
    if (at_seam === undefined) {
        hook.request_not_seen++;
        to.log({ kind: "copies_request_not_seen", seq, purpose, seen: seen.length });
    } else if (at_seam.config_text !== request.config_text || at_seam.options_text !== request.options_text) {
        hook.request_differ++;
        to.log({ kind: "copies_request_differ", seq, purpose, config_equal: at_seam.config_text === request.config_text,
            options: at_seam.options_text === request.options_text ? "equal" : { seam: at_seam.options_text, hook: request.options_text },
            config_lengths: [at_seam.config_text.length, request.config_text.length] });
    } else {
        hook.request_equal++;
    }
    const answer = ask(to, counted, request.text, hook);
    if (answer?.ok !== true) {
        const reason = String(answer?.refused ?? "no answer");
        hook.refused[reason] = (hook.refused[reason] ?? 0) + 1;
        if (answer?.panic === true) hook.panics++;
        to.log({ kind: "copies_run", seq, purpose, ts_ms, refused: reason, panic: answer?.panic === true });
        return made;
    }
    const differences: Difference[] = [];
    try {
        differences.push(...valueDifferences(made, lossOutcomeOf(answer), "disturbance_trial", 24));
    } catch (error) {
        differences.push({ member: "(build)", at: "threw", ts: "", core: String(error instanceof Error ? error.message : error) });
    }
    if (at_seam !== undefined) {
        const core_loops = coreLoopsByTickLoop(answer.loops ?? {});
        for (const loop of new Set([...Object.keys(at_seam.loops), ...Object.keys(core_loops)])) {
            const a = at_seam.loops[loop], b = core_loops[loop];
            if (a?.ticks !== b?.ticks || a?.loops !== b?.loops) differences.push({ member: `loop ${loop}`, at: "", ts: JSON.stringify(a ?? null), core: JSON.stringify(b ?? null) });
        }
        if (fillsDiffer(at_seam.fills, answer.fills)) {
            const core_fills: string[] = Array.isArray(answer.fills) ? answer.fills.map(asCodec) : [];
            differences.push({ member: "fill reports", at: "", ts: JSON.stringify(at_seam.fills).slice(0, 400), core: JSON.stringify(core_fills).slice(0, 400) });
        }
    }
    hook.compared++;
    if (differences.length === 0) {
        hook.equal++;
    } else {
        hook.differ++;
        for (const member of new Set(differences.map(d => d.member))) bump(hook.differ_members, member);
        to.log({ kind: "copies_differ", seq, purpose, differences: differences.slice(0, 24) });
    }
    to.log({ kind: "copies_run", seq, purpose, ts_ms, equal: differences.length === 0, ticks: answer.ticks });
    return made;
}

function copiesCoreRun(to: RunBackend, counted: ShadowCounts, hook: CopiesHookCounts, seq: number, purpose: string | null,
    request: ReturnType<typeof copiesRequestOf>, before: string | undefined, simulate: () => LossOutcome): LossOutcome {
    if (before !== undefined) return hookTypeScript(to, hook, seq, purpose, before, simulate);
    const asked_at = hook.core_ms;
    const answer = ask(to, counted, request.text, hook);
    const core_ms = hook.core_ms - asked_at;
    if (answer?.ok !== true) {
        const reason = String(answer?.refused ?? "no answer");
        hook.refused[reason] = (hook.refused[reason] ?? 0) + 1;
        return hookTypeScript(to, hook, seq, purpose, `core refused: ${reason}`, simulate, answer?.panic === true, core_ms);
    }
    // an open ledger counts the warm-up's shadow: an answer without it is left to TypeScript
    if (tickLedgerOn() && answer.shadow === undefined) return hookTypeScript(to, hook, seq, purpose, "shadow not given", simulate, false, core_ms);
    const started = now();
    let outcome: LossOutcome;
    try {
        outcome = lossOutcomeOf(answer);
    } catch (error) {
        hook.build_ms += now() - started;
        return hookTypeScript(to, hook, seq, purpose, `adapter: ${error instanceof Error ? error.message : String(error)}`, simulate, false, core_ms);
    }
    // what the run's own steps tell the generation's bookkeeping: its loops, its warm-up's shadow, its fill
    feedTheLoops(answer.loops ?? {});
    feedTheShadow(answer.shadow);
    feedTheFills(answer.fills);
    const build_ms = now() - started;
    hook.build_ms += build_ms;
    hook.answered++;
    hook.answered_ticks += Number(answer.ticks ?? 0);
    to.log({ kind: "copies_run", seq, purpose, core: true, ticks: answer.ticks, core_ms, build_ms });
    return outcome;
}

/** The seam's line for a run of one copy alone the hook above asks in shadow mode */
const ALONE_AT_THE_HOOK = "run of one copy alone (asked at the hook)";

/** The members the alone hook asks for: the recorders (`drops`), and the warm-up's shadow, which an open ledger counts */
const ALONE_MEMBERS = { drops: true, shadow: true };

/** A run of one copy alone as plain values, for the shadow's compare: each recorder's four members, and the last tick */
function aloneValues(run: AloneRead): unknown {
    return { recorders: new Map([...run.recorders].map(([id, recorder]) => [id, { hands: [...recorder.hands], pickups: [...recorder.pickups],
        hand_ends: [...recorder.hand_ends], last_tick: recorder.last_tick }])), last_tick: run.last_tick };
}

/**
 * The hook above the run seam for the lane check's run of one copy alone (shared-lane-verdict.ts `runAlone`, whose `on_context`
 * puts a drop recorder on the inserters it names), answered from the core's `drops` member
 * (core-result.ts `aloneReadOf`). `inputOf` gives the run's seam input as `runClockOnBuild` makes it; `simulate` is the TypeScript
 * run. Off unless the installer turns it on (`RunBackend.alone`); then as `copiesLossRun`:
 * - Shadow mode: TypeScript makes the run (the seam hands up its request texts, loops and fills, compared exactly with the hook's
 *   request and the core's answer); then the core is asked and what the hook would return is compared deep and exact with
 *   TypeScript's: every recorder's hands, pickups, hand ends and last tick in their order, the run's last tick, and the hand of
 *   every taker for every item the core gives. TypeScript's is returned.
 * - Core mode: the core's answer, its loops, shadow and fills fed to the bookkeeping; a refusal or an answer that makes no run
 *   go to `simulate`, counted by reason.
 */
export function aloneLaneRun<T extends AloneRead>(inputOf: () => AloneSeamInput, simulate: () => T): T {
    const to = activeBackend();
    const counted = counts;
    if (to === undefined || counted === undefined || to.alone !== true) return simulate();
    const hook = counted.alone_hook;
    const seq = hook.runs++;
    const purpose = tickScopeNow()?.purpose ?? tickPurposeRunning();
    let input: AloneSeamInput;
    let request: ReturnType<typeof requestOf>;
    let before: string | undefined;
    try {
        input = inputOf();
        request = requestOf(input.config, input.options, ALONE_MEMBERS);
    } catch (error) {
        return aloneTypeScript(to, hook, seq, purpose, `adapter: the request: ${error instanceof Error ? error.message : String(error)}`, simulate);
    }
    if (request.live.length > 0) before = "live member";
    before ??= unprovenFallbackOf(input.config, { options: input.options }) ?? exactFallbackOf(input.config, input.options, false)
        ?? (to.refuseAhead === true ? configFallbackOf(input.config, { options: input.options }) : undefined);
    if (before !== undefined) return aloneTypeScript(to, hook, seq, purpose, before, simulate);
    return to.mode === "core"
        ? aloneCoreRun(to, counted, hook, seq, purpose, input, request, simulate)
        : aloneShadowRun(to, counted, hook, seq, purpose, input, request, simulate);
}

/** TypeScript's run at the alone hook, counted by reason */
function aloneTypeScript<T>(to: RunBackend, hook: CopiesHookCounts, seq: number, purpose: string | null, reason: string, simulate: () => T,
    panic = false, core_ms = 0): T {
    bump(hook.fallback, reason);
    if (panic) hook.panics++;
    const started = now();
    let threw = false;
    try {
        return simulate();
    } catch (error) {
        threw = true;
        throw error;
    } finally {
        const ms = now() - started;
        hook.ts_ms += ms;
        to.log({ kind: "alone_run", seq, purpose, core: false, reason, ts_ms: ms, core_ms, ...(threw && { threw: true }) });
    }
}

function aloneShadowRun<T extends AloneRead>(to: RunBackend, counted: ShadowCounts, hook: CopiesHookCounts, seq: number, purpose: string | null,
    input: AloneSeamInput, request: ReturnType<typeof requestOf>, simulate: () => T): T {
    const outer = seam_seen, outer_watch = seam_watch;
    const seen: SeamSeen[] = [];
    seam_seen = seen;
    seam_watch = "alone";
    let made: T;
    const started = now();
    try {
        made = simulate();
    } catch (error) {
        seam_seen = outer;
        seam_watch = outer_watch;
        hook.threw++;
        hook.ts_ms += now() - started;
        const answer = ask(to, counted, request.text, hook);
        if (answer?.ok === true) {
            hook.differ++;
            bump(hook.differ_members, "TypeScript threw, the core answered");
            to.log({ kind: "alone_differ", seq, purpose, differences: [{ member: "(threw)", at: "", ts: String(error instanceof Error ? `${error.name}: ${error.message}` : error), core: "answered" }] });
        }
        throw error;
    }
    seam_seen = outer;
    seam_watch = outer_watch;
    const ts_ms = now() - started;
    hook.ts_ms += ts_ms;
    const at_seam = seen.length === 1 ? seen[0] : undefined;
    if (at_seam === undefined) {
        hook.request_not_seen++;
        to.log({ kind: "alone_request_not_seen", seq, purpose, seen: seen.length });
    } else if (at_seam.config_text !== request.config_text || at_seam.options_text !== request.options_text) {
        hook.request_differ++;
        to.log({ kind: "alone_request_differ", seq, purpose, config_equal: at_seam.config_text === request.config_text,
            options: at_seam.options_text === request.options_text ? "equal" : { seam: at_seam.options_text, hook: request.options_text } });
    } else {
        hook.request_equal++;
    }
    const answer = ask(to, counted, request.text, hook);
    if (answer?.ok !== true) {
        const reason = String(answer?.refused ?? "no answer");
        hook.refused[reason] = (hook.refused[reason] ?? 0) + 1;
        if (answer?.panic === true) hook.panics++;
        to.log({ kind: "alone_run", seq, purpose, ts_ms, refused: reason, panic: answer?.panic === true });
        return made;
    }
    const differences: Difference[] = [];
    try {
        const built = aloneReadOf(answer, input.ids, input.taker_ids);
        differences.push(...valueDifferences(aloneValues(made), aloneValues(built), "alone", 24));
        // the hand of every taker for every item the core gives, through each side's own handOf
        for (const entry of Array.isArray(answer.drops) ? answer.drops : []) {
            if (!input.taker_ids.includes(entry.id)) continue;
            for (const [item] of entry.hand_sizes as [string, number][]) {
                let ts_hand: unknown, core_hand: unknown;
                try { ts_hand = made.handOf(entry.id, item); } catch (error) { ts_hand = `threw: ${error instanceof Error ? error.message : String(error)}`; }
                try { core_hand = built.handOf(entry.id, item); } catch (error) { core_hand = `threw: ${error instanceof Error ? error.message : String(error)}`; }
                if (!Object.is(ts_hand, core_hand)) differences.push({ member: "handOf", at: `${entry.id} ${item}`, ts: String(ts_hand), core: String(core_hand) });
            }
        }
    } catch (error) {
        differences.push({ member: "(build)", at: "threw", ts: "", core: String(error instanceof Error ? error.message : error) });
    }
    if (at_seam !== undefined) {
        const core_loops = coreLoopsByTickLoop(answer.loops ?? {});
        for (const loop of new Set([...Object.keys(at_seam.loops), ...Object.keys(core_loops)])) {
            const a = at_seam.loops[loop], b = core_loops[loop];
            if (a?.ticks !== b?.ticks || a?.loops !== b?.loops) differences.push({ member: `loop ${loop}`, at: "", ts: JSON.stringify(a ?? null), core: JSON.stringify(b ?? null) });
        }
        if (fillsDiffer(at_seam.fills, answer.fills)) {
            const core_fills: string[] = Array.isArray(answer.fills) ? answer.fills.map(asCodec) : [];
            differences.push({ member: "fill reports", at: "", ts: JSON.stringify(at_seam.fills).slice(0, 400), core: JSON.stringify(core_fills).slice(0, 400) });
        }
    }
    hook.compared++;
    if (differences.length === 0) {
        hook.equal++;
    } else {
        hook.differ++;
        for (const member of new Set(differences.map(d => d.member))) bump(hook.differ_members, member);
        to.log({ kind: "alone_differ", seq, purpose, differences: differences.slice(0, 24) });
    }
    to.log({ kind: "alone_run", seq, purpose, ts_ms, equal: differences.length === 0, ticks: answer.ticks });
    return made;
}

function aloneCoreRun<T extends AloneRead>(to: RunBackend, counted: ShadowCounts, hook: CopiesHookCounts, seq: number, purpose: string | null,
    input: AloneSeamInput, request: ReturnType<typeof requestOf>, simulate: () => T): T {
    const asked_at = hook.core_ms;
    const answer = ask(to, counted, request.text, hook);
    const core_ms = hook.core_ms - asked_at;
    if (answer?.ok !== true) {
        const reason = String(answer?.refused ?? "no answer");
        hook.refused[reason] = (hook.refused[reason] ?? 0) + 1;
        return aloneTypeScript(to, hook, seq, purpose, `core refused: ${reason}`, simulate, answer?.panic === true, core_ms);
    }
    if (tickLedgerOn() && answer.shadow === undefined) return aloneTypeScript(to, hook, seq, purpose, "shadow not given", simulate, false, core_ms);
    const started = now();
    let built: AloneRead;
    try {
        built = aloneReadOf(answer, input.ids, input.taker_ids);
    } catch (error) {
        hook.build_ms += now() - started;
        return aloneTypeScript(to, hook, seq, purpose, `adapter: ${error instanceof Error ? error.message : String(error)}`, simulate, false, core_ms);
    }
    feedTheLoops(answer.loops ?? {});
    feedTheShadow(answer.shadow);
    feedTheFills(answer.fills);
    const build_ms = now() - started;
    hook.build_ms += build_ms;
    hook.answered++;
    hook.answered_ticks += Number(answer.ticks ?? 0);
    to.log({ kind: "alone_run", seq, purpose, core: true, ticks: answer.ticks, core_ms, build_ms });
    // the callers read the recorders' public members, the last tick and handOf alone (shared-lane-verdict.ts)
    return built as T;
}

// ---- the span hook: the lane verdict's run of the copies read over its second half (shared-lane-verdict.ts `copiesSpanOf`) ----

/** The seam's line for a span run of the copies the hook above asks in shadow mode */
const SPAN_AT_THE_HOOK = "span run of the copies (asked at the hook)";

/** The members the span hook asks for: the copies' record, and the warm-up's shadow, which an open ledger counts */
const SPAN_MEMBERS = { copies: true, shadow: true };

/**
 * What a span run gives its reader, from the core's `copies` member: what the
 * copies made (`made`), the run's last tick from the recorders' own ticker (`run_last_tick`: the tick `copiesSpanOf`'s ticker
 * reads, takers or none; `last_tick` is the takers' and is 0 with none), and the output belt's hands where the run has one
 */
function spanPartsOf(answer: any): { made: ReturnType<typeof madeAtEndsOf>; last_tick: number; output_belt: OutputBeltRun | undefined } {
    const copies = answer?.copies;
    if (copies === undefined || copies === null || typeof copies !== "object") throw new Error("the core's answer has no copies");
    if (copies.refused !== undefined) throw new Error(`the core's copies refused: ${String(copies.refused)}`);
    if (copies.run_last_tick === undefined) throw new Error("the core's copies have no run_last_tick");
    const taken = copiesTakesOf(copies);
    return { made: taken.made as ReturnType<typeof madeAtEndsOf>, last_tick: Number(copies.run_last_tick), output_belt: taken.output_belt };
}

/**
 * The hook above the run seam for the lane verdict's span run of the copies (shared-lane-verdict.ts `copiesSpanOf`: a ticker of
 * its own in `after_inserters`, the copies' made, the output belt). `inputOf` gives the run's seam input (`copiesSpanSeamInput`);
 * `read` makes the caller's span from what the run gives (`spanPartsOf`); `simulate` is the TypeScript run. Off unless the installer
 * turns it on (`RunBackend.span`); then as `copiesLossRun`: shadow mode compares what `read` makes of the core's answer deep and
 * exact with TypeScript's span, and the loops and fills with the seam's; core mode returns it, and a refusal or an answer that
 * makes no span goes to `simulate`, counted by reason.
 */
export function copiesSpanRun<S>(inputOf: () => CopiesSeamInput, read: (made: ReturnType<typeof madeAtEndsOf>, last_tick: number, output_belt: OutputBeltRun | undefined) => S,
    simulate: () => S): S {
    return copiesRunAtHook("span", inputOf, answer => {
        const parts = spanPartsOf(answer);
        return read(parts.made, parts.last_tick, parts.output_belt);
    }, (made, answer) => {
        const parts = spanPartsOf(answer);
        const differences = valueDifferences(made, read(parts.made, parts.last_tick, parts.output_belt), "span", 24);
        // the member's own rule: where there is a taker, the takers' last tick is the ticker's
        if (Array.isArray(answer.copies.takes) && answer.copies.takes.length > 0 && Number(answer.copies.last_tick) !== parts.last_tick) {
            differences.push({ member: "run_last_tick", at: "with a taker", ts: String(answer.copies.last_tick), core: String(parts.last_tick) });
        }
        return differences;
    }, simulate);
}

// ---- the takes hook: the lane verdict's run of the copies read whole (shared-lane-verdict.ts `copyLaneTakes`) ----

/** The seam's line for a takes run of the copies the hook below asks in shadow mode */
const TAKES_AT_THE_HOOK = "takes run of the copies (asked at the hook)";

/** A takes run's output belt as its readers read it: every copy's hands, and whether each was held (`OutputBeltRun.held`) */
function takesComparedOf<T extends { output_belt?: OutputBeltRun }>(taken: T): unknown {
    const belt = taken.output_belt;
    if (belt === undefined) return taken;
    return { ...taken, output_belt: { hands: belt.hands, held: [...belt.hands.values()].flat().map(hand => belt.held(hand)) } };
}

/**
 * The hook above the run seam for the lane verdict's run of the copies read whole (shared-lane-verdict.ts `copyLaneTakes`:
 * each taker's hands, what the copies made, the takers' last tick, the output belt, the stops and every hand of each taker),
 * from the core's `copies` member (core-result.ts `copiesTakesOf`). `inputOf` gives the run's seam input
 * (`copiesSpanSeamInput`: the same run with other readers); `read` makes the caller's value of it; `simulate` is the
 * TypeScript run. Off unless the installer turns it on (`RunBackend.takes`); then as `copiesSpanRun`: shadow mode compares
 * the core's value deep and exact with TypeScript's (the output belt by its hands and whether each was held), and the loops
 * and fills with the seam's; core mode returns it, and a refusal or an answer that makes none goes to `simulate`.
 */
export function copiesTakesRun<T extends { output_belt?: OutputBeltRun }>(inputOf: () => CopiesSeamInput,
    read: (taken: ReturnType<typeof copiesTakesOf>) => T, simulate: () => T): T {
    const readOf = (answer: any): T => read(copiesTakesOf(answer?.copies));
    return copiesRunAtHook("takes", inputOf, readOf,
        (taken, answer) => valueDifferences(takesComparedOf(taken), takesComparedOf(readOf(answer)), "takes", 24), simulate);
}

/**
 * The span and takes hooks' run of the copies, by `kind`: `readOf` makes the caller's value of the core's answer,
 * `differencesOf` lays TypeScript's value beside the answer (shadow mode)
 */
function copiesRunAtHook<S>(kind: "span" | "takes", inputOf: () => CopiesSeamInput, readOf: (answer: any) => S,
    differencesOf: (made: S, answer: any) => Difference[], simulate: () => S): S {
    const to = activeBackend();
    const counted = counts;
    if (to === undefined || counted === undefined || to[kind] !== true) return simulate();
    const hook = kind === "span" ? counted.span_hook : counted.takes_hook;
    const seq = hook.runs++;
    const purpose = tickScopeNow()?.purpose ?? tickPurposeRunning();
    const fallback = (reason: string, panic = false, core_ms = 0): S => {
        bump(hook.fallback, reason);
        if (panic) hook.panics++;
        const started = now();
        let threw = false;
        try {
            return simulate();
        } catch (error) {
            threw = true;
            throw error;
        } finally {
            const ms = now() - started;
            hook.ts_ms += ms;
            to.log({ kind: `${kind}_run`, seq, purpose, core: false, reason, ts_ms: ms, core_ms, ...(threw && { threw: true }) });
        }
    };
    let input: CopiesSeamInput;
    let request: ReturnType<typeof copiesRequestOf>;
    let before: string | undefined;
    try {
        input = inputOf();
        before = copiesFallbackOf(input) ?? unprovenFallbackOf(input.config, { options: input.options, copies: true }) ?? exactFallbackOf(input.config, input.options, false)
            ?? configFallbackOf(input.config, { options: input.options, copies: true });
        request = copiesRequestOf(input, SPAN_MEMBERS);
    } catch (error) {
        return fallback(`adapter: the request: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (before === undefined && request.live.length > 0) before = "live member";
    if (before !== undefined) return fallback(before);
    if (to.mode === "core") {
        const asked_at = hook.core_ms;
        const answer = ask(to, counted, request.text, hook);
        const core_ms = hook.core_ms - asked_at;
        if (answer?.ok !== true) {
            const reason = String(answer?.refused ?? "no answer");
            bump(hook.refused, reason);
            return fallback(`core refused: ${reason}`, answer?.panic === true, core_ms);
        }
        if (tickLedgerOn() && answer.shadow === undefined) return fallback("shadow not given", false, core_ms);
        const started = now();
        let span: S;
        try {
            span = readOf(answer);
        } catch (error) {
            hook.build_ms += now() - started;
            return fallback(`adapter: ${error instanceof Error ? error.message : String(error)}`, false, core_ms);
        }
        feedTheLoops(answer.loops ?? {});
        feedTheShadow(answer.shadow);
        feedTheFills(answer.fills);
        const build_ms = now() - started;
        hook.build_ms += build_ms;
        hook.answered++;
        hook.answered_ticks += Number(answer.ticks ?? 0);
        to.log({ kind: `${kind}_run`, seq, purpose, core: true, ticks: answer.ticks, core_ms, build_ms });
        return span;
    }
    // shadow mode: TypeScript's value, the seam handing up what it saw; then the core's value against it
    const outer = seam_seen, outer_watch = seam_watch;
    const seen: SeamSeen[] = [];
    seam_seen = seen;
    seam_watch = kind;
    let made: S;
    const started = now();
    try {
        made = simulate();
    } catch (error) {
        seam_seen = outer;
        seam_watch = outer_watch;
        hook.threw++;
        hook.ts_ms += now() - started;
        throw error;
    }
    seam_seen = outer;
    seam_watch = outer_watch;
    const ts_ms = now() - started;
    hook.ts_ms += ts_ms;
    const at_seam = seen.length === 1 ? seen[0] : undefined;
    if (at_seam === undefined) {
        hook.request_not_seen++;
        to.log({ kind: `${kind}_request_not_seen`, seq, purpose, seen: seen.length });
    } else if (at_seam.config_text !== request.config_text || at_seam.options_text !== request.options_text) {
        hook.request_differ++;
        to.log({ kind: `${kind}_request_differ`, seq, purpose, config_equal: at_seam.config_text === request.config_text,
            options: at_seam.options_text === request.options_text ? "equal" : { seam: at_seam.options_text, hook: request.options_text } });
    } else {
        hook.request_equal++;
    }
    const answer = ask(to, counted, request.text, hook);
    if (answer?.ok !== true) {
        const reason = String(answer?.refused ?? "no answer");
        bump(hook.refused, reason);
        if (answer?.panic === true) hook.panics++;
        to.log({ kind: `${kind}_run`, seq, purpose, ts_ms, refused: reason, panic: answer?.panic === true });
        return made;
    }
    const differences: Difference[] = [];
    try {
        differences.push(...differencesOf(made, answer));
    } catch (error) {
        differences.push({ member: "(build)", at: "threw", ts: "", core: String(error instanceof Error ? error.message : error) });
    }
    if (at_seam !== undefined) {
        const core_loops = coreLoopsByTickLoop(answer.loops ?? {});
        for (const loop of new Set([...Object.keys(at_seam.loops), ...Object.keys(core_loops)])) {
            const a = at_seam.loops[loop], b = core_loops[loop];
            if (a?.ticks !== b?.ticks || a?.loops !== b?.loops) differences.push({ member: `loop ${loop}`, at: "", ts: JSON.stringify(a ?? null), core: JSON.stringify(b ?? null) });
        }
        if (fillsDiffer(at_seam.fills, answer.fills)) {
            const core_fills: string[] = Array.isArray(answer.fills) ? answer.fills.map(asCodec) : [];
            differences.push({ member: "fill reports", at: "", ts: JSON.stringify(at_seam.fills).slice(0, 400), core: JSON.stringify(core_fills).slice(0, 400) });
        }
    }
    hook.compared++;
    if (differences.length === 0) {
        hook.equal++;
    } else {
        hook.differ++;
        for (const member of new Set(differences.map(d => d.member))) bump(hook.differ_members, member);
        to.log({ kind: `${kind}_differ`, seq, purpose, differences: differences.slice(0, 24) });
    }
    to.log({ kind: `${kind}_run`, seq, purpose, ts_ms, equal: differences.length === 0, ticks: answer.ticks });
    return made;
}

// ---- the ladder hook: the rate judge's run of the copies with its stops (shared-lane-verdict.ts `ladderRunOf`) ----

/** The seam's line for a ladder run the hook above asks in shadow mode */
const LADDER_AT_THE_HOOK = "ladder run of the copies (asked at the hook)";

/** The seam input of a ladder run, as the hook rebuilds it: the as-built config, the options as entered (their `go_on_at` with a placeholder `goOn`), the layout */
export type LadderSeamInput = CopiesSeamInput;

/**
 * What the ladder hook takes from its caller (`ladderRunOf`): the seam input, the ends' counts of window cycles, a reason the
 * caller leaves the run to TypeScript (the maker log's recorders), the span read at an end from what the copies made so far
 * (`copiesViewOf`), and the reading of the run to its end from the core's `copies` member (`shortfallsViewOf` and the run of
 * one copy alone)
 */
export interface LadderParts<S, F> {
    input: () => LadderSeamInput;
    window_cycles: readonly number[];
    unasked?: string;
    /** `output_belt`: the belt's hands done by `last_tick`, where the config states an output belt (`outputBeltOf`) */
    spanOf(made: ReturnType<typeof madeAtEndsOf>, last_tick: number, output_belt: OutputBeltRun | undefined): S;
    fourOf(taken: ReturnType<typeof copiesTakesOf>): F;
}

/** A ladder run's counts: the hook's, with the end each run stopped at ("0", "1", "full") and the core's calls */
export interface LadderHookCounts extends CopiesHookCounts {
    stopped_at: Record<string, number>;
    calls: number;
    judge_calls: number;
}

/** Why a ladder run goes to TypeScript before the core is asked, from its input */
function ladderFallbackOf(input: LadderSeamInput): string | undefined {
    return copiesFallbackOf(input) ?? unprovenFallbackOf(input.config, { options: input.options, copies: true }) ?? exactFallbackOf(input.config, input.options, false)
        ?? configFallbackOf(input.config, { options: input.options, copies: true });
}

/** The ladder run's request with the stop asked (`stop_at`, the index of an end or null) in place of `goOn`, and the members */
function ladderRequestOf(input: LadderSeamInput, window_cycles: readonly number[], stop_at: number | null, members: Record<string, boolean>) {
    const go_on_at = { window_cycles: [...window_cycles], stop_at } as unknown as RunOptions["go_on_at"];
    return copiesRequestOf({ ...input, options: { ...input.options, go_on_at } }, members);
}

/** What the core's ladder calls made: the result as the caller reads it, the calls, the stop, the last call's answer */
interface LadderMade<S, F> {
    result: { spans: S[]; four?: F };
    calls: number;
    stop: string;
    last: any;
    /** A refusal, an answer that makes nothing, or an error of the judge's: where it came (`at` the call) */
    refused?: { reason: string; at: number; panic: boolean };
}

/**
 * The adapter's contract for `go_on_at`: ask with `stop_at` 0; for each new
 * entry of `copies_at_ends` build the span and ask `judge` once (the multiple of the end: 1 at the first, 2 at the second);
 * where it answers false at the end the run stopped at, the spans are the result; where it answers true there, ask again with
 * the next `stop_at`, then null (at most three calls), the last asking the `copies` member, read as the run to its end. An
 * end the core did not reach (the run ended before it) goes straight to null.
 */
function ladderCoreCalls<S, F>(to: RunBackend, counted: ShadowCounts, hook: LadderHookCounts, input: LadderSeamInput, parts: LadderParts<S, F>,
    judge: (span: S, count: number, index: number) => boolean, onEntry?: (span: S, index: number, call: number) => void): LadderMade<S, F> {
    const spans: S[] = [];
    let stop_at: number | null = 0;
    let calls = 0;
    let last: any;
    // a config with an output belt: every call asks the `copies` member, whose belt hands, cut back to each end's tick, are the
    // span's (`copies_at_ends` gives no hands)
    const belt = (input.config as { output_belt?: unknown }).output_belt != null;
    for (;;) {
        const members: Record<string, boolean> = stop_at === null || belt ? { copies: true, shadow: true } : { shadow: true };
        const request = ladderRequestOf(input, parts.window_cycles, stop_at, members);
        calls++;
        hook.calls++;
        last = ask(to, counted, request.text, hook);
        if (last?.ok !== true) return { result: { spans }, calls, stop: "refused", last, refused: { reason: String(last?.refused ?? "no answer"), at: calls, panic: last?.panic === true } };
        const entries = last.copies_at_ends;
        if (!Array.isArray(entries)) return { result: { spans }, calls, stop: "refused", last, refused: { reason: "copies_at_ends not given", at: calls, panic: false } };
        if (belt && last.copies?.output_belt === undefined) return { result: { spans }, calls, stop: "refused", last, refused: { reason: "copies.output_belt not given", at: calls, panic: false } };
        // a rerun from tick 0 reaches the same ends: only the new ones are judged
        for (let index = 0; index < entries.length; index++) {
            const entry = entries[index];
            const last_tick = Number(entry.last_tick);
            const span = parts.spanOf(madeAtEndsOf(entry.made), last_tick, belt ? outputBeltOf(last.copies.output_belt, last_tick) : undefined);
            onEntry?.(span, index, calls);
            if (index < spans.length) continue;
            spans.push(span);
            hook.judge_calls++;
            if (!judge(span, Number(entry.count), index)) {
                if (stop_at !== index) return { result: { spans }, calls, stop: "refused", last, refused: { reason: `the judge stopped at end ${index}, the core at ${String(stop_at)}`, at: calls, panic: false } };
                return { result: { spans }, calls, stop: String(index), last };
            }
        }
        if (stop_at === null) {
            if (last.copies === undefined || last.copies?.refused !== undefined) {
                return { result: { spans }, calls, stop: "refused", last, refused: { reason: `copies ${last.copies === undefined ? "not given" : `refused: ${String(last.copies.refused)}`}`, at: calls, panic: false } };
            }
            return { result: { spans, four: parts.fourOf(copiesTakesOf(last.copies)) }, calls, stop: "full", last };
        }
        stop_at = entries.length > stop_at && stop_at + 1 < parts.window_cycles.length ? stop_at + 1 : null;
    }
}

/**
 * The hook above the run seam for the rate judge's ladder run of the copies (shared-lane-verdict.ts `ladderRunOf`: one run of
 * the copies asked at the ends of the long run's window cycles and of twice as many whether to go on, `go_on_at`, read to its
 * end where it does). Off unless the installer turns it on (`RunBackend.ladder`). `simulate(judge)` is TypeScript's ladder
 * run with `judge` as its `goOn`; `judge` is the caller's.
 * - Shadow mode: TypeScript makes the run with the caller's judge, each answer recorded (the seam hands up its request texts,
 *   loops and fills); then the core is asked as core mode asks it, with a judge that gives TypeScript's answers in turn (the
 *   caller's judge holds state the caller reads after: it is never called twice); every span the core gives is compared with
 *   TypeScript's span of that end, the ends judged with TypeScript's, what the caller reads (the spans, and the run to its end
 *   with the run of one copy alone) deep and exact, and the last call's loops and fills with the seam's. TypeScript's is returned.
 * - Core mode: the core's calls with the caller's judge; the last call's loops, warm-up shadow and fills fed to the
 *   bookkeeping. A refusal goes to `simulate(judge)`; where it comes after the judge was asked (a second or third call), the
 *   judge is asked again by TypeScript's run (the rate judge's answers are of the span alone: at_once, at_twice and grew are set,
 *   never summed).
 */
export function ladderLaneRun<S, F>(parts: LadderParts<S, F>, judge: (span: S, count: number) => boolean,
    simulate: (judge: (span: S, count: number) => boolean) => { spans: S[]; four?: F }): { spans: S[]; four?: F } {
    const to = activeBackend();
    const counted = counts;
    if (to === undefined || counted === undefined || to.ladder !== true) return simulate(judge);
    const hook = counted.ladder_hook;
    const seq = hook.runs++;
    const purpose = tickScopeNow()?.purpose ?? tickPurposeRunning();
    let input: LadderSeamInput;
    let before: string | undefined = parts.unasked;
    try {
        input = parts.input();
        before ??= ladderFallbackOf(input);
        if (before === undefined && ladderRequestOf(input, parts.window_cycles, 0, {}).live.length > 0) before = "live member";
    } catch (error) {
        return ladderTypeScript(to, hook, seq, purpose, `adapter: the request: ${error instanceof Error ? error.message : String(error)}`, () => simulate(judge));
    }
    if (before !== undefined) return ladderTypeScript(to, hook, seq, purpose, before, () => simulate(judge));
    return to.mode === "core"
        ? ladderCoreRun(to, counted, hook, seq, purpose, input, parts, judge, simulate)
        : ladderShadowRun(to, counted, hook, seq, purpose, input, parts, judge, simulate);
}

function ladderTypeScript<T>(to: RunBackend, hook: LadderHookCounts, seq: number, purpose: string | null, reason: string, simulate: () => T,
    panic = false, core_ms = 0): T {
    bump(hook.fallback, reason);
    if (panic) hook.panics++;
    const started = now();
    let threw = false;
    try {
        return simulate();
    } catch (error) {
        threw = true;
        throw error;
    } finally {
        const ms = now() - started;
        hook.ts_ms += ms;
        to.log({ kind: "ladder_run", seq, purpose, core: false, reason, ts_ms: ms, core_ms, ...(threw && { threw: true }) });
    }
}

function ladderCoreRun<S, F>(to: RunBackend, counted: ShadowCounts, hook: LadderHookCounts, seq: number, purpose: string | null, input: LadderSeamInput,
    parts: LadderParts<S, F>, judge: (span: S, count: number) => boolean, simulate: (judge: (span: S, count: number) => boolean) => { spans: S[]; four?: F }): { spans: S[]; four?: F } {
    const asked_at = hook.core_ms;
    const started = now();
    let made: LadderMade<S, F>;
    try {
        made = ladderCoreCalls(to, counted, hook, input, parts, (span, count) => judge(span, count));
    } catch (error) {
        hook.build_ms += now() - started;
        return ladderTypeScript(to, hook, seq, purpose, `adapter: ${error instanceof Error ? error.message : String(error)}`, () => simulate(judge), false, hook.core_ms - asked_at);
    }
    const core_ms = hook.core_ms - asked_at;
    if (made.refused !== undefined) {
        bump(hook.refused, made.refused.reason);
        return ladderTypeScript(to, hook, seq, purpose, `core refused${made.refused.at > 1 ? " after the judge" : ""}: ${made.refused.reason}`, () => simulate(judge), made.refused.panic, core_ms);
    }
    if (tickLedgerOn() && made.last.shadow === undefined) return ladderTypeScript(to, hook, seq, purpose, "shadow not given", () => simulate(judge), false, core_ms);
    feedTheLoops(made.last.loops ?? {});
    feedTheShadow(made.last.shadow);
    feedTheFills(made.last.fills);
    const build_ms = now() - started - core_ms;
    hook.build_ms += build_ms;
    hook.answered++;
    hook.answered_ticks += Number(made.last.ticks ?? 0);
    bump(hook.stopped_at, made.stop);
    to.log({ kind: "ladder_run", seq, purpose, core: true, stop: made.stop, calls: made.calls, ticks: made.last.ticks, core_ms, build_ms });
    return made.result;
}

function ladderShadowRun<S, F>(to: RunBackend, counted: ShadowCounts, hook: LadderHookCounts, seq: number, purpose: string | null, input: LadderSeamInput,
    parts: LadderParts<S, F>, judge: (span: S, count: number) => boolean, simulate: (judge: (span: S, count: number) => boolean) => { spans: S[]; four?: F }): { spans: S[]; four?: F } {
    const answers: { count: number; answer: boolean }[] = [];
    const recording = (span: S, count: number): boolean => {
        const answer = judge(span, count);
        answers.push({ count, answer });
        return answer;
    };
    const outer = seam_seen, outer_watch = seam_watch;
    const seen: SeamSeen[] = [];
    seam_seen = seen;
    seam_watch = "ladder";
    let made: { spans: S[]; four?: F };
    const started = now();
    try {
        made = simulate(recording);
    } catch (error) {
        seam_seen = outer;
        seam_watch = outer_watch;
        hook.threw++;
        hook.ts_ms += now() - started;
        throw error;
    }
    seam_seen = outer;
    seam_watch = outer_watch;
    const ts_ms = now() - started;
    hook.ts_ms += ts_ms;
    const ts_stop = made.four !== undefined ? "full" : String(made.spans.length - 1);
    // the hook's request (with TypeScript's go_on_at, its goOn a function) against what the seam was given
    const at_seam = seen.length === 1 ? seen[0] : undefined;
    const as_given = copiesRequestOf(input);
    if (at_seam === undefined) {
        hook.request_not_seen++;
        to.log({ kind: "ladder_request_not_seen", seq, purpose, seen: seen.length });
    } else if (at_seam.config_text !== as_given.config_text || at_seam.options_text !== as_given.options_text) {
        hook.request_differ++;
        to.log({ kind: "ladder_request_differ", seq, purpose, config_equal: at_seam.config_text === as_given.config_text,
            options: at_seam.options_text === as_given.options_text ? "equal" : { seam: at_seam.options_text, hook: as_given.options_text } });
    } else {
        hook.request_equal++;
    }
    const differences: Difference[] = [];
    const asked_at = hook.core_ms;
    let core: LadderMade<S, F> | undefined;
    try {
        core = ladderCoreCalls(to, counted, hook, input, parts, (span, count, index) => {
            const ts = answers[index];
            if (ts === undefined) {
                differences.push({ member: "judge", at: `end ${index}`, ts: "not asked", core: `asked (count ${count})` });
                return false;
            }
            if (ts.count !== count) differences.push({ member: "judge", at: `end ${index} count`, ts: String(ts.count), core: String(count) });
            return ts.answer;
        }, (span, index, call) => {
            // every span the core gives, a rerun's included, against TypeScript's span at that end
            const theirs = made.spans[index];
            if (theirs === undefined) differences.push({ member: "span", at: `end ${index} (call ${call})`, ts: "none", core: "given" });
            else differences.push(...valueDifferences(theirs, span, `span ${index} (call ${call})`, 6));
        });
    } catch (error) {
        differences.push({ member: "(build)", at: "threw", ts: "", core: String(error instanceof Error ? error.stack ?? error.message : error) });
    }
    const core_ms = hook.core_ms - asked_at;
    if (core?.refused !== undefined) {
        bump(hook.refused, core.refused.reason);
        if (core.refused.panic) hook.panics++;
        to.log({ kind: "ladder_run", seq, purpose, ts_ms, core_ms, ts_stop, refused: core.refused.reason, at_call: core.refused.at });
        return made;
    }
    if (core !== undefined) {
        if (answers.length !== core.result.spans.length) differences.push({ member: "judge", at: "ends asked", ts: String(answers.length), core: String(core.result.spans.length) });
        if (core.stop !== ts_stop) differences.push({ member: "stop", at: "", ts: ts_stop, core: core.stop });
        differences.push(...valueDifferences(made, core.result, "ladder", 24));
        if (at_seam !== undefined) {
            const core_loops = coreLoopsByTickLoop(core.last.loops ?? {});
            for (const loop of new Set([...Object.keys(at_seam.loops), ...Object.keys(core_loops)])) {
                const a = at_seam.loops[loop], b = core_loops[loop];
                if (a?.ticks !== b?.ticks || a?.loops !== b?.loops) differences.push({ member: `loop ${loop}`, at: "", ts: JSON.stringify(a ?? null), core: JSON.stringify(b ?? null) });
            }
            if (fillsDiffer(at_seam.fills, core.last.fills)) {
                const core_fills: string[] = Array.isArray(core.last.fills) ? core.last.fills.map(asCodec) : [];
                differences.push({ member: "fill reports", at: "", ts: JSON.stringify(at_seam.fills).slice(0, 400), core: JSON.stringify(core_fills).slice(0, 400) });
            }
        }
        bump(hook.stopped_at, ts_stop);
    }
    hook.compared++;
    if (differences.length === 0) {
        hook.equal++;
    } else {
        hook.differ++;
        for (const member of new Set(differences.map(d => d.member))) bump(hook.differ_members, member);
        to.log({ kind: "ladder_differ", seq, purpose, differences: differences.slice(0, 24) });
    }
    to.log({ kind: "ladder_run", seq, purpose, ts_ms, core_ms, ts_stop, calls: core?.calls, equal: differences.length === 0, ticks: core?.last?.ticks });
    return made;
}

/** What a run line tells of the run's options besides its purpose: the stock asked (and its detail), the fuel levels, a timeline, and a reader */
function shapeOf(options: RunOptions): Record<string, unknown> {
    return {
        ...(options.machine_stock === true && { stock: options.stock_detail ?? "full" }),
        ...(options.fuel_levels === true && { fuel: true }),
        ...(options.timeline_recording !== undefined && { timeline: true }),
        ...(options.on_context !== undefined && { reader: true }),
        ...(options.cold_start !== true && { planning: true }),
    };
}
